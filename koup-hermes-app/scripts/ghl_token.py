"""Read a client's current GHL access token from the Koup database. It never renews a token.
Usage: python3 ghl_token.py            (list clients)
       python3 ghl_token.py "<client>" (prints JSON with location_id and access_token)"""
import base64, ctypes, json, os, sys
import psycopg

def decrypt(key, iv, tag, data, aad):
    c = ctypes.CDLL("libcrypto.so.3")
    c.EVP_CIPHER_CTX_new.restype = c.EVP_aes_256_gcm.restype = ctypes.c_void_p
    ctx, n, out = ctypes.c_void_p(c.EVP_CIPHER_CTX_new()), ctypes.c_int(), ctypes.create_string_buffer(len(data) + 16)
    ok = c.EVP_DecryptInit_ex(ctx, ctypes.c_void_p(c.EVP_aes_256_gcm()), None, key, iv) == 1
    ok = ok and c.EVP_DecryptUpdate(ctx, None, ctypes.byref(n), aad, len(aad)) == 1
    ok = ok and c.EVP_DecryptUpdate(ctx, out, ctypes.byref(n), data, len(data)) == 1
    size = n.value
    ok = ok and c.EVP_CIPHER_CTX_ctrl(ctx, 17, 16, ctypes.c_char_p(tag)) == 1 and c.EVP_DecryptFinal_ex(ctx, None, ctypes.byref(n)) == 1
    c.EVP_CIPHER_CTX_free(ctx)
    if not ok: sys.exit("The key does not unlock this token.")
    return out.raw[:size].decode()

want = sys.argv[1] if len(sys.argv) > 1 else None
with psycopg.connect(os.environ["KOUP_LIVE_READONLY_DATABASE_URL"]) as db:
    rows = db.execute("""select c.name, m.external_location_id, t.mapping_id::text, t.connection_id::text, t.encrypted_access_token, t.access_token_iv,
        t.access_token_auth_tag, t.access_token_expires_at, t.access_token_expires_at > now()
        from agency_ghl_location_token t join agency_integration_mapping m on m.id = t.mapping_id join client c on c.id = m.client_id
        where t.status = 'active' and (%s::text is null or c.name ilike '%%' || %s || '%%') order by c.name""", (want, want)).fetchall()
if want is None:
    for r in rows: print(r[0], "|", r[1], "|", "valid" if r[8] else "expired, waiting for Koup Platform")
elif len(rows) != 1: sys.exit("Matches: " + (", ".join(r[0] for r in rows) or "none"))
else:
    name, loc, mapping, conn, data, iv, tag, until, valid = rows[0]
    if not valid: sys.exit("Expired. Koup Platform has not renewed it yet.")
    b = base64.b64decode
    print(json.dumps({"client": name, "location_id": loc, "expires_at": str(until), "access_token":
        decrypt(b(os.environ["GHL_CREDENTIALS_ENCRYPTION_KEY"]), b(iv), b(tag), b(data), f"koup:onboarding:ghl:agency-location:{mapping}:{conn}:{loc}:access".encode())}))
