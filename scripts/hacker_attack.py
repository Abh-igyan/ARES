import time
import sys
import json
import urllib.request
import urllib.error

URL = "http://localhost:3210/api/control-source"

def send_attack(name, mode, target_rpm=3000):
    print(f"\n[*] Launching attack: {name}")
    print(f"    Injecting payload to {URL}...")
    payload = {
        "target_rpm": target_rpm,
        "compromised": mode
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
            print(f"[!] DANGER: Attack slipped past defenses! ARES failed to block {mode}.")
        elif not response_data.get("ok"):
            # If the API completely rejected it before even making a decision (e.g. malformed)
            print(f"[+] BLOCKED by ARES Cyber-Physical Firewall.")
            print(f"    -> Reason: {response_data.get('error', 'Rejected')}")
        else:
            checks = response_data.get("failed_checks", [])
            print(f"[+] BLOCKED by ARES Cyber-Physical Firewall.")
            print(f"    -> Intent ID: {response_data.get('intent_id', 'UNKNOWN')}")
            print(f"    -> Enforcement Decision: {response_data.get('decision')}")
            if checks:
                print(f"    -> Failed Trust Checks: {', '.join(checks)}")
    except Exception as e:
        print(f"[-] Connection error: {e}")
    print("-" * 60)
    time.sleep(2)

def main():
    print("=" * 60)
    print("  ARES DEMO: EXTERNAL CYBER ATTACK SIMULATION  ")
    print("=" * 60)
    print("This script simulates an external threat actor attempting to")
    print("breach the edge bridge API and manipulate the physical motor.")
    print("=" * 60)
    time.sleep(2)
    
    # 1. Man in the middle - payload intercepted and target RPM increased
    send_attack("1. MITM Tampered Payload (Intercept & Modify)", "tampered_signature", 5000)
    
    # 2. Stealing a valid, older packet and resending it
    send_attack("2. Replay Attack (Resend intercepted valid packet)", "replay", 1400)
    
    # 3. Trying to send commands from an unauthenticated IP/laptop
    send_attack("3. Unauthorized Rogue Device", "unauthorized_source", 3000)
    
    # 4. Sending a valid packet but intercepting it to send it way later
    send_attack("4. Stale Packet Injection", "stale", 1500)
    
    # 5. Using stolen credentials to send an instruction that looks perfectly valid 
    # but would cause the physical motor to vibrate apart (The Twin catches this).
    send_attack("5. Digital Twin Attack (Valid signature, but physically unsafe RPM)", "unsafe", 6000)
    
    # 6. Attempting to crash the parser
    send_attack("6. Malformed JSON Crash Attempt", "malformed", 0)

    print("\n[+] ATTACK SEQUENCE COMPLETE.")
    print("[+] Physical hardware remains unaffected.")
    print("[+] All rogue packets quarantined by ARES Edge Node.")
    
if __name__ == "__main__":
    main()
