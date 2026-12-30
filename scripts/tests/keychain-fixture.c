// Exercise an isolated item with UI disabled. Never search the login keychain.
#include <Security/Security.h>
#include <string.h>

int main(int argc, char **argv) {
    if (argc != 3 || SecKeychainSetUserInteractionAllowed(false) != errSecSuccess)
        return 2;
    SecKeychainRef test = NULL;
    const char service[] = "helios-test";
    const char account[] = "dev";
    const char value[] = "isolated-fixture";
    const UInt32 length = sizeof(value) - 1;
    if (strcmp(argv[1], "create") == 0) {
        if (SecKeychainCreate(argv[2], length, value, false, NULL, &test))
            return 3;
        return SecKeychainAddGenericPassword(test, sizeof(service)-1, service,
            sizeof(account)-1, account, length, value, NULL) ? 4 : 0;
    }
    if (SecKeychainOpen(argv[2], &test) || SecKeychainUnlock(test, length, value, true))
        return 5;
    // Match the SecItemCopyMatching query used by security-framework, scoped
    // explicitly to this test keychain.
    const void *chains[] = {test};
    CFArrayRef list = CFArrayCreate(NULL, chains, 1, &kCFTypeArrayCallBacks);
    const void *keys[] = {kSecClass, kSecAttrService, kSecAttrAccount,
                         kSecReturnData, kSecMatchSearchList};
    const void *values[] = {kSecClassGenericPassword, CFSTR("helios-test"), CFSTR("dev"),
                           kCFBooleanTrue, list};
    CFDictionaryRef query = CFDictionaryCreate(NULL, keys, values, 5,
        &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    CFTypeRef out = NULL;
    OSStatus status = SecItemCopyMatching(query, &out);
    CFRelease(query);
    CFRelease(list);
    if (status == errSecInteractionNotAllowed || status == errSecAuthFailed)
        return 6;
    if (status || CFDataGetLength(out) != length || memcmp(CFDataGetBytePtr(out), value, length))
        return 7;
    CFRelease(out);
    return 0;
}
