use super::*;
use std::io::{Read, Seek, SeekFrom, Write};
use std::sync::{Arc, Mutex as SyncMutex};
use tempfile::{spooled_tempfile, SpooledTempFile};

pub(super) type Cells = Vec<Vec<Cell>>;
const MEMORY_LIMIT: usize = 8 * 1024 * 1024;
const BLOCK_BYTES: usize = 1024 * 1024;
const BLOCK_ROWS: usize = 128;

struct Block {
    row: usize,
    position: u64,
    bytes: usize,
}

// An append-only cache, indexed by small blocks. The anonymous file is
// removed when the result (and any in-flight export) is dropped.
struct Store {
    file: SpooledTempFile,
    blocks: Vec<Block>,
    rows: usize,
}

#[derive(Clone)]
pub(super) struct Cache(Arc<SyncMutex<Store>>);

impl Default for Cache {
    fn default() -> Self {
        Self::new(MEMORY_LIMIT)
    }
}
impl Cache {
    fn new(limit: usize) -> Self {
        Self(Arc::new(SyncMutex::new(Store {
            file: spooled_tempfile(limit),
            blocks: vec![],
            rows: 0,
        })))
    }

    fn append(&self, rows: &[Vec<Cell>]) -> Output<()> {
        let mut store = self.0.lock().map_err(err)?;
        let mut position = store.file.seek(SeekFrom::End(0)).map_err(err)?;
        let mut first = 0;
        while first < rows.len() {
            let mut stop = first;
            let mut size = 0;
            while stop < rows.len() && stop - first < BLOCK_ROWS {
                let bytes = row_size(&rows[stop]);
                if stop > first && size + bytes > BLOCK_BYTES {
                    break;
                }
                size += bytes;
                stop += 1;
            }
            let data = serde_json::to_vec(&rows[first..stop]).map_err(err)?;
            store.file.write_all(&data).map_err(err)?;
            let row = store.rows;
            store.blocks.push(Block {
                row,
                position,
                bytes: data.len(),
            });
            store.rows += stop - first;
            position += data.len() as u64;
            first = stop;
        }
        Ok(())
    }

    pub(super) async fn push(&self, rows: Cells) -> Output<Cells> {
        let cache = self.clone();
        tokio::task::spawn_blocking(move || {
            cache.append(&rows)?;
            Ok(rows)
        })
        .await
        .map_err(err)?
    }

    // Reads never advance the live SQL stream. Wide rows may shorten a page.
    pub(super) fn read(&self, offset: usize, size: usize) -> Output<Cells> {
        let mut store = self.0.lock().map_err(err)?;
        let end = offset.saturating_add(size).min(store.rows);
        if offset >= end {
            return Ok(vec![]);
        }
        let start = store.blocks.partition_point(|b| b.row <= offset) - 1;
        let mut page = Vec::new();
        let mut consumed = 0;
        for i in start..store.blocks.len() {
            let Block {
                row,
                position,
                bytes,
            } = store.blocks[i];
            if row >= end || consumed >= BLOCK_BYTES * 2 {
                break;
            }
            store.file.seek(SeekFrom::Start(position)).map_err(err)?;
            let mut data = vec![0; bytes];
            store.file.read_exact(&mut data).map_err(err)?;
            let rows: Cells = serde_json::from_slice(&data).map_err(err)?;
            page.extend(
                rows.into_iter()
                    .take(end - row)
                    .skip(offset.saturating_sub(row)),
            );
            consumed += bytes;
        }
        Ok(page)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spill_and_random_access_preserve_rows() {
        let cache = Cache::new(100);
        let rows: Cells = (0..1001)
            .map(|i| vec![Some(format!("{i}\n中")), None])
            .collect();
        cache.append(&rows[..500]).unwrap();
        assert!(cache.0.lock().unwrap().file.is_rolled());
        assert_eq!(cache.read(498, 5).unwrap(), rows[498..500]);
        cache.append(&rows[500..]).unwrap();
        assert_eq!(cache.read(490, 200).unwrap(), rows[490..690]);
        assert_eq!(cache.read(1000, 128).unwrap(), rows[1000..]);
        assert!(cache.read(1001, 10).unwrap().is_empty());
        assert_eq!(cache.read(0, 128).unwrap(), rows[..128]);
    }
}
