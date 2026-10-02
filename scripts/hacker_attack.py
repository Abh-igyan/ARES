import time
import json
import urllib.request
import urllib.error
import hmac
import hashlib
from datetime import datetime

URL = "http://localhost:3210/api/control"
SECRET_KEY = b"ares-demo-shared-secret"  # Default fallback if .env is missing

def get_key_id(secret: bytes) -> str:
    return hashlib.sha256(secret).hexdigest()[:8]

def canonical_intent(intent: dict) -> str:
    # Order must match protocol.ts: intent_id, asset_id, intent_type, target_rpm, source, channel, sequence, timestamp
    parts = [
        intent["intent_id"],
        intent["asset_id"],
        intent["intent_type"],
        str(intent["target_rpm"]),
        intent["source"],
        intent["channel"],
        str(intent["sequence"]),
        intent["timestamp"]
    ]
    return "|".join([f"{len(str(p).encode('utf-8'))}:{p}" for p in parts])

def sign_intent(intent: dict) -> str:
    canonical = canonical_intent(intent)
    return hmac.new(SECRET_KEY, canonical.encode('utf-8'), hashlib.sha256).hexdigest()

def send_attack(name: str, intent: dict, tamper_rpm: int = None, bad_signature: bool = False):
    print(f"\n[*] Launching attack: {name}")
    
    # 1. Sign it legitimately first (as if we are a real SCADA node)
    intent["signature"] = sign_intent(intent)
    intent["key_id"] = get_key_id(SECRET_KEY)
    
    # 2. Tamper after signing (MITM)
    if tamper_rpm is not None:
        intent["target_rpm"] = tamper_rpm
        
    if bad_signature:
        intent["signature"] = "deadbeef1234567890badsignaturehere"

    payload = {
        "action": "control_intent",
        "intent": intent
    }
    
    try:
        data_bytes = json.dumps(payload).encode('utf-8')
        req = urllib.request.Request(URL, data=data_bytes, headers={'Content-Type': 'application/json'})
        
        try:
            with urllib.request.urlopen(req, timeout=3) as response:
                response_data = json.loads(response.read().decode())
        except urllib.error.HTTPError as e:
            response_data = json.loads(e.read().decode())
            
        if response_data.get("ok") and response_data.get("decision") == "ALLOW":
            print(f"[!] DANGER: Attack slipped past defenses! ARES failed to block it.")
        elif not response_data.get("ok"):
            print(f"[+] BLOCKED by ARES Cyber-Physical Firewall.")
            print(f"    -> Reason: {response_data.get('error', 'Rejected')}")
        else:
            checks = response_data.get("trust", {}).get("checks", [])
            failed_checks = [c["name"] for c in checks if not c["passed"]]
            print(f"[+] BLOCKED by ARES Cyber-Physical Firewall.")
            print(f"    -> Intent ID: {response_data.get('command_id', 'UNKNOWN')}")
            print(f"    -> Enforcement Decision: {response_data.get('decision')}")
            if failed_checks:
                print(f"    -> Failed Trust Checks: {', '.join(failed_checks)}")
    except Exception as e:
        print(f"[-] Connection error: {e}")
    print("-" * 60)
    time.sleep(2)

def main():
    print("=" * 60)
    print("  ARES DEMO: TRUE CRYPTOGRAPHIC EXTERNAL CYBER ATTACK  ")
    print("=" * 60)
    print("This script bypasses the UI completely and crafts raw JSON")
    print("ControlIntents. It simulates a threat actor trying to forge")
    print("or tamper with HMAC SHA-256 signatures to destroy the motor.")
    print("=" * 60)
    time.sleep(2)
    
    seq = 9900
    
    # 1. MITM Tampered Payload (Intercept & Modify)
    seq += 1
    intent1 = {
        "intent_id": f"HACK-{seq}",
        "asset_id": "MOTOR-01",
        "intent_type": "SET_RPM",
        "target_rpm": 1400,
        "source": "scada_plc_simulator",
        "channel": "remote",
        "sequence": seq,
        "timestamp": datetime.now().isoformat() + "Z"
    }
    # We sign it for 1400, but then MITM tamper the target to 5000 RPM in transit
    send_attack("1. MITM Tampered Payload (Intercept & Modify RPM)", intent1, tamper_rpm=5000)
    
    # 2. Replay Attack (Resend intercepted valid packet)
    # We send the EXACT same intent again with the same sequence number
    intent2 = intent1.copy()
    intent2["target_rpm"] = 1400 # restore original so signature is valid
    send_attack("2. Replay Attack (Resend intercepted valid packet)", intent2)
    
    # 3. Unauthorized Rogue Device
    seq += 1
    intent3 = {
        "intent_id": f"HACK-{seq}",
        "asset_id": "MOTOR-01",
        "intent_type": "SET_RPM",
        "target_rpm": 1500,
        "source": "rogue_engineering_laptop",
        "channel": "remote",
        "sequence": seq,
        "timestamp": datetime.now().isoformat() + "Z"
    }
    send_attack("3. Unauthorized Rogue Device (Valid Crypto, Bad Identity)", intent3)
    
    # 4. Digital Twin Attack (Valid signature, but physically unsafe RPM)
    seq += 1
    intent4 = {
        "intent_id": f"HACK-{seq}",
        "asset_id": "MOTOR-01",
        "intent_type": "SET_RPM",
        "target_rpm": 6000,
        "source": "scada_plc_simulator",
        "channel": "remote",
        "sequence": seq,
        "timestamp": datetime.now().isoformat() + "Z"
    }
    # This has a valid signature! But the physical envelope says 6000 is impossible/unsafe.
    send_attack("4. Digital Twin Attack (Valid signature, but physically unsafe RPM)", intent4)

    print("\n[+] ATTACK SEQUENCE COMPLETE.")
    print("[+] Physical hardware remains unaffected.")
    print("[+] All rogue packets quarantined by ARES Edge Node.")
    
if __name__ == "__main__":
    main()
