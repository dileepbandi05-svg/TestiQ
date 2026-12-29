# Use in a network, backup and recovery

## HTTPS

Without HTTPS, others in the network can read passwords and data. You need a certificate for the server's name from your IT department or a certificate authority.

1. Put `fullchain.pem` and `privkey.pem` into a folder that only the administrator of the server can read.
2. In `.env`, set:

   ```
   QORVEX_PUBLIC_URL=https://testiq.example.com
   QORVEX_BIND=0.0.0.0
   QORVEX_PORT=80
   QORVEX_TLS_DIR=/etc/testiq/tls
   COMPOSE_FILE=docker-compose.yml:docker-compose.https.yml
   ```

   On Windows, `COMPOSE_FILE` uses `;` instead of `:`.
3. `docker compose up -d --build`. The sign-in follows the new address by itself.

TEST IQ then answers on port 443 with TLS 1.2 or 1.3, and port 80 only leads there. After renewing the certificate: `docker compose restart web`. People have to connect VS Code again, because the address is a new one.

## Before others use it

- Open only ports 443 and 80 in the firewall.
- Read [Security](../security/security.md), also the known gaps.
- Give each person an account of their own. Keep at least two Admin Testers.
- Plan backups, and try a recovery once.
- Mark live systems as *production* in their environments.

## Backup

`node scripts/backup.mjs` saves the databases, the evidence and `.env` into `backups/<date and time>/`. TEST IQ keeps running.

| Option | Meaning |
| --- | --- |
| `--to <folder>` | Another place, best on another computer |
| `--keep 14` | Afterwards removes all but the 14 newest backups in that folder |

**A backup contains every secret of the installation**, because without the encryption key nobody could read the stored test accounts. Protect it like the server itself.

Check a backup with `node scripts/backup.mjs verify <backup>`.

Every night, on Linux with `crontab -e`:

```
30 2 * * * cd /opt/testiq && node scripts/backup.mjs --to /mnt/backup/testiq --keep 14 >> /var/log/testiq-backup.log 2>&1
```

On Windows, create a task in *Task Scheduler* that starts `node` with `scripts\backup.mjs --to E:\Backup --keep 14` in the project folder.

Not in a backup: the AI models, the lists of known weaknesses and waiting messages of the queue. They are fetched or made again.

## Recovery

On the same or a new computer with Docker, Node.js and the files of the same or a newer TEST IQ version:

```
node scripts/backup.mjs restore <backup>
docker compose up -d --build
```

- On a new computer, `.env` comes from the backup.
- If there are projects already, the command stops. With `--replace` it first saves what is there, then overwrites it.
- It refuses a backup that is incomplete or was changed, and compares the numbers of records afterwards.

After a failed upgrade: put the files of the old version back, then `restore <backup> --replace`.
