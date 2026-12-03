"""Provision BankExpenses keys directly in the Worker."""

import argparse
import base64
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import secrets
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def wrangler_secret(name, secret, config):
    package = ROOT / "node_modules" / "wrangler"
    node = shutil.which("node")
    if not node or not (package / "package.json").is_file():
        raise SystemExit("Install Wrangler in the project before creating secrets.")
    entry = json.loads((package / "package.json").read_text(encoding="utf-8"))["bin"]["wrangler"]
    command = [node, package / entry, "secret"]
    target = ["--config", config] if config else []
    existing = json.loads(subprocess.check_output([*command, "list", "--format", "json", *target], cwd=ROOT))
    if any(item["name"] == name for item in existing):
        raise SystemExit(f"Worker secret {name} already exists. It was preserved.")
    subprocess.run([*command, "put", name, *target], cwd=ROOT, input=secret, check=True)


def create_certificate(config):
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
    wrangler_secret("ENABLE_BANKING_PRIVATE_KEY", secret, config)
    path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    print(f"Upload this public certificate in Enable Banking: {path}")


def create_owner_setup(config):
    path = ROOT / ".bankexpenses-setup.dpapi"
    if path.exists():
        raise SystemExit("A protected setup code already exists. Open the Windows launcher to use it.")
    powershell = shutil.which("powershell.exe")
    if not powershell:
        raise SystemExit("Run owner setup in your own Windows user account.")
    code = secrets.token_urlsafe(32)
    encrypted = subprocess.check_output(
        [powershell, "-NoProfile", "-NonInteractive", "-Command",
         "$ErrorActionPreference = 'Stop'; "
         "$null = [Reflection.Assembly]::Load('System.Security, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a'); "
         "$bytes = [Text.Encoding]::ASCII.GetBytes([Console]::In.ReadLine()); "
         "$wrapped = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, 'CurrentUser'); "
         "[Console]::WriteLine([Convert]::ToBase64String($wrapped))"],
        input=code + "\n", text=True,
    ).strip()
    if not base64.b64decode(encrypted, validate=True):
        raise SystemExit("Windows could not protect the setup code.")
    expires = datetime.now(timezone.utc) + timedelta(days=2)
    hashed = hashlib.sha256(code.encode("ascii")).hexdigest()
    wrangler_secret("OWNER_SETUP", f"{hashed}.{int(expires.timestamp() * 1000)}".encode("ascii"), config)
    path.write_text(encrypted, encoding="ascii")
    print("Open BankExpenses.cmd to retrieve the one-time setup code. It expires in 48 hours.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("key", choices=("bank", "data", "auth", "owner"))
    parser.add_argument("--config", type=Path, help="Use this Wrangler configuration instead of the default.")
    args = parser.parse_args()
    config = args.config.resolve() if args.config else None
    if config and (not config.is_file() or config.name.endswith(".example.jsonc")):
        parser.error("--config must point to an existing deployment configuration, not an example.")
    if args.key == "bank":
        create_certificate(config)
    elif args.key == "owner":
        create_owner_setup(config)
    else:
        name = "DATA_KEY" if args.key == "data" else "AUTH_KEY"
        wrangler_secret(name, base64.b64encode(secrets.token_bytes(32)), config)


if __name__ == "__main__":
    main()
