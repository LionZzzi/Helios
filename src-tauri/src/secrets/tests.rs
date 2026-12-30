use super::vault::{Keychain, Vault};
use super::*;
use rusqlite::Connection;
use std::collections::HashMap;

#[derive(Default)]
struct Keys {
    master: Option<Vec<u8>>,
    old: HashMap<String, Vec<u8>>,
    reads: usize,
    creates: usize,
    legacy_reads: usize,
    denied: bool,
    deny_delete: bool,
}
impl Keychain for Keys {
    fn master(&mut self, _: &Connection) -> Output<Option<Vec<u8>>> {
        self.reads += 1;
        if self.denied {
            return Err("denied".into());
        }
        Ok(self.master.clone())
    }
    fn create(&mut self, _: &Connection, bytes: &[u8]) -> Output<()> {
        assert!(self.master.is_none());
        self.creates += 1;
        self.master = Some(bytes.to_vec());
        Ok(())
    }
    fn legacy(&mut self, name: &str) -> Output<Option<Vec<u8>>> {
        self.legacy_reads += 1;
        Ok(self.old.get(name).cloned())
    }
    fn forget(&mut self, name: &str) -> Output<()> {
        if self.deny_delete {
            return Err("denied".into());
        }
        self.old.remove(name);
        Ok(())
    }
}

fn fixture() -> Vault<Keys> {
    Vault::new(Connection::open_in_memory().unwrap(), Keys::default()).unwrap()
}

#[test]
fn one_key_per_process_across_connections_and_reopens() -> Output<()> {
    let mut v = fixture();
    v.save(None, None, None)?;
    assert_eq!(v.keys.reads, 0);
    v.save(None, Some("one"), Some("first"))?;
    v.save(None, Some("two"), Some("second"))?;
    assert_eq!(v.keys.creates, 1);
    assert_eq!(v.keys.master.as_ref().unwrap().len(), 32);
    assert_eq!(v.get("one")?, "first");
    assert_eq!(v.get("two")?, "second");
    assert_eq!(v.keys.legacy_reads, 0);
    let mut reopened = Vault::new(v.db, v.keys)?;
    let before = reopened.keys.reads;
    for _ in 0..5 {
        assert_eq!(reopened.get("one")?, "first");
        assert_eq!(reopened.get("two")?, "second");
    }
    assert_eq!(reopened.keys.reads, before + 1);
    assert_eq!(reopened.keys.creates, 1);
    assert_eq!(reopened.keys.legacy_reads, 0);
    Ok(())
}

#[test]
fn migrate_only_requested_password_after_commit() -> Output<()> {
    let mut v = fixture();
    v.keys.old.insert("one".into(), b"old".to_vec());
    v.keys.old.insert("two".into(), b"other".to_vec());
    v.db.execute_batch("PRAGMA query_only=ON").unwrap();
    assert!(v.get("one").is_err());
    assert!(v.keys.old.contains_key("one"));
    v.db.execute_batch("PRAGMA query_only=OFF").unwrap();
    assert_eq!(v.get("one")?, "old");
    assert!(!v.keys.old.contains_key("one"));
    assert!(v.keys.old.contains_key("two"));
    let reads = v.keys.legacy_reads;
    assert_eq!(v.get("one")?, "old");
    assert_eq!(v.keys.legacy_reads, reads);
    v.save(Some("two"), None, None)?;
    assert!(v.keys.old.is_empty());
    Ok(())
}

#[test]
fn missing_denied_or_wrong_key_never_replaces_existing_data() -> Output<()> {
    let mut v = fixture();
    v.save(None, Some("one"), Some("saved"))?;
    let key = v.keys.master.take();
    let mut v = Vault::new(v.db, v.keys)?;
    assert!(v.get("one").is_err());
    assert!(v.save(None, Some("two"), Some("new")).is_err());
    assert_eq!(v.keys.creates, 1);
    v.keys.denied = true;
    assert!(v.save(Some("one"), Some("one"), Some("replace")).is_err());
    v.keys.denied = false;
    v.keys.master = Some(vec![9; 32]);
    assert!(v.save(Some("one"), Some("one"), Some("replace")).is_err());
    v.keys.master = key;
    assert_eq!(v.get("one")?, "saved");
    // A cached key must still match the database before replacing a password.
    v.db.execute("UPDATE passwords_v1 SET sealed=X'00' WHERE id=X''", [])
        .unwrap();
    assert!(v
        .save(Some("one"), Some("one"), Some("replacement"))
        .is_err());
    Ok(())
}

#[test]
fn changes_require_new_password_and_forgetting_removes_it() -> Output<()> {
    check_saved_password(fixture())?;
    // Exercise real DPAPI on Windows without touching any persistent user data.
    #[cfg(windows)]
    check_saved_password(Vault::new(
        Connection::open_in_memory().unwrap(),
        SystemKeys,
    )?)?;
    Ok(())
}

fn check_saved_password<K: Keychain>(mut v: Vault<K>) -> Output<()> {
    v.save(None, Some("one"), Some("密码🔑"))?;
    let mut v = Vault::new(v.db, v.keys)?;
    assert!(v.save(Some("one"), Some("two"), None).is_err());
    assert_eq!(v.get("one")?, "密码🔑");
    assert!(v.get("two").is_err());
    v.save(Some("one"), Some("one"), None)?;
    assert_eq!(v.get("one")?, "密码🔑");
    v.save(Some("one"), Some("one"), Some("updated"))?;
    assert_eq!(v.get("one")?, "updated");
    v.save(Some("one"), Some("two"), Some("replacement"))?;
    let mut v = Vault::new(v.db, v.keys)?;
    assert!(v.get("one").is_err());
    assert_eq!(v.get("two")?, "replacement");
    v.save(Some("two"), None, None)?;
    let mut v = Vault::new(v.db, v.keys)?;
    assert!(v.get("two").is_err());
    Ok(())
}

#[test]
fn endpoint_binding_matches_legacy_and_separates_tls_ssh_and_identity() {
    let mut p: Profile = serde_json::from_value(serde_json::json!({
        "id":"abc","kind":"mysql","host":"db.test","port":3306,"user":"me",
        "database":"example","tls":true,"remember":true
    }))
    .unwrap();
    let id = account(&p);
    assert_eq!(id, r#"["abc","mysql","db.test",3306,"me",true]"#);
    p.database = "other".into();
    assert_eq!(account(&p), id);
    for change in ["host", "tls", "user", "id", "kind", "port", "ssh", "ca"] {
        let mut other = p.clone();
        match change {
            "host" => other.host.push('x'),
            "tls" => other.tls = false,
            "user" => other.user.push('x'),
            "id" => other.id.push('x'),
            "kind" => other.kind = crate::Kind::Postgres,
            "port" => other.port += 1,
            "ssh" => {
                other.settings.ssh = Some(crate::tunnel::Jump {
                    host: "jump.test".into(),
                    port: 22,
                    user: "me".into(),
                    key: String::new(),
                })
            }
            _ => other.settings.ca = "ca".into(),
        }
        assert_ne!(account(&other), id);
    }
}

#[test]
fn stored_passwords_are_randomized_and_bound_to_the_endpoint() -> Output<()> {
    let mut v = fixture();
    let value = "test-only-private-value";
    v.save(None, Some("one"), Some(value))?;
    let ciphertext = |v: &Vault<Keys>| -> Vec<u8> {
        v.db.query_row(
            "SELECT sealed FROM passwords_v1 WHERE length(id) > 0",
            [],
            |r| r.get(0),
        )
        .unwrap()
    };
    let first = ciphertext(&v);
    assert!(!first
        .windows(value.len())
        .any(|bytes| bytes == value.as_bytes()));
    v.save(Some("one"), Some("one"), Some(value))?;
    assert_ne!(first, ciphertext(&v));
    v.save(None, Some("two"), Some("other"))?;
    v.db.execute(
        "UPDATE passwords_v1 SET sealed = ?1 WHERE length(id)>0",
        [&first],
    )
    .unwrap();
    assert_eq!(v.get("one")?, value);
    assert!(v.get("two").is_err());
    v.db.execute(
        "UPDATE passwords_v1 SET sealed = X'00' WHERE length(id)>0",
        [],
    )
    .unwrap();
    assert!(v.get("one").is_err());
    assert_eq!(v.keys.legacy_reads, 0);
    Ok(())
}

#[test]
fn interruption_during_first_migration_does_not_strand_the_next_write() -> Output<()> {
    let mut v = fixture();
    v.keys.old.insert("one".into(), b"original".to_vec());
    v.db.execute_batch(
        "CREATE TRIGGER fail BEFORE INSERT ON passwords_v1 WHEN length(new.id) > 0
        BEGIN SELECT RAISE(ABORT, 'simulated disk failure'); END;",
    )
    .unwrap();
    assert!(v.get("one").is_err());
    assert_eq!(v.keys.creates, 1);
    assert!(v.keys.old.contains_key("one"));
    v.db.execute_batch("DROP TRIGGER fail").unwrap();
    assert_eq!(v.get("one")?, "original");
    assert_eq!(v.keys.creates, 1);
    let mut reopened = Vault::new(v.db, v.keys)?;
    assert_eq!(reopened.get("one")?, "original");
    Ok(())
}

#[test]
fn interrupted_legacy_cleanup_does_not_restore_forgotten_passwords() -> Output<()> {
    let mut v = fixture();
    v.keys.old.insert("one".into(), b"original".to_vec());
    v.keys.deny_delete = true;
    assert_eq!(v.get("one")?, "original");
    assert!(v.save(Some("one"), None, None).is_err());
    let mut v = Vault::new(v.db, v.keys)?;
    v.keys.deny_delete = false;
    assert_eq!(v.get("one")?, "original");
    assert_eq!(v.keys.legacy_reads, 1);
    v.save(Some("one"), None, None)?;
    assert!(v.keys.old.is_empty());
    assert!(v.get("one").is_err());
    Ok(())
}
