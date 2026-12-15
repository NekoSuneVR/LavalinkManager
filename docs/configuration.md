# Configuration

Settings that must be known before the manager starts. Everything else is changed in the dashboard.

## API

| Variable             | Default                  | Meaning                                                                                                           |
| -------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| `LM_PUBLIC_URL`      | `http://localhost:3000`  | Address people type in their browser. Changes from any other address are refused. Use `https` for secure cookies. |
| `LM_HOST`            | `127.0.0.1`              | Address the API listens on                                                                                        |
| `LM_PORT`            | `4000`                   | Port the API listens on                                                                                           |
| `LM_DATABASE_URL`    | `./data/manager.db`      | Path of a SQLite file, or a `postgres://` address                                                                 |
| `LM_MASTER_KEY_FILE` | `./data/keys/master.key` | File with the encryption key. Created if it does not exist.                                                       |
| `LM_MASTER_KEY`      | none                     | The encryption key itself, instead of a file                                                                      |
| `LM_TRUST_PROXY`     | `loopback`               | Which reverse proxies may report the visitor's address: `loopback`, `none` or a list of addresses                 |
| `LM_LOG_LEVEL`       | `info`                   | How much is logged                                                                                                |

Relative paths start at `apps/api`.

## Dashboard

| Variable     | Default                 | Meaning                                                                                       |
| ------------ | ----------------------- | --------------------------------------------------------------------------------------------- |
| `LM_API_URL` | `http://127.0.0.1:4000` | Where the dashboard finds the API. **Read while building**, so build again after changing it. |

## Changing the encryption key

Back up the database and the current key first.

1. Put a new key on the first line of the key file and keep the old one on the second. With `LM_MASTER_KEY`, separate them with a comma. Create a key with `openssl rand -base64 32`.
2. Restart the API. New secrets use the first key, and old ones can still be read.
3. Open Settings, Encryption, and choose "Move to the current key".
4. When it says that every stored secret uses the current key, remove the old one and restart.

The manager refuses to start if a stored secret needs a key that is missing.
