"""Create a data key or a certificate and send the private material to Wrangler over stdin."""

import argparse
import base64
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import secrets
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def wrangler_secret(name, secret):
    package = ROOT / "node_modules" / "wrangler"
    node = shutil.which("node")
    if not node or not (package / "package.json").is_file():
        raise SystemExit("Install Wrangler in the project before creating secrets.")
    entry = json.loads((package / "package.json").read_text(encoding="utf-8"))["bin"]["wrangler"]
    command = [node, package / entry, "secret"]
    existing = json.loads(subprocess.check_output([*command, "list", "--format", "json"], cwd=ROOT))
    if any(item["name"] == name for item in existing):
        raise SystemExit(f"Worker secret {name} already exists. It was preserved.")
    subprocess.run([*command, "put", name], cwd=ROOT, input=secret, check=True)


def create_certificate():
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    path = ROOT / "enable-banking-public.crt"
    if path.exists():
        raise SystemExit("The public certificate already exists. Move it before intentionally rotating the bank key.")
    private = rsa.generate_private_key(public_exponent=65537, key_size=4096)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "BankExpenses Personal")])
    now = datetime.now(timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(private.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now - timedelta(minutes=5))
            .not_valid_after(now + timedelta(days=365)).sign(private, hashes.SHA256()))
    secret = private.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    wrangler_secret("ENABLE_BANKING_PRIVATE_KEY", secret)
    path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    print(f"Upload this public certificate in Enable Banking: {path}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("key", choices=("bank", "data"))
    args = parser.parse_args()
    if args.key == "bank":
        create_certificate()
    else:
        wrangler_secret("DATA_KEY", base64.b64encode(secrets.token_bytes(32)))


if __name__ == "__main__":
    main()
