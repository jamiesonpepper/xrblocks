@hardware @ubox @e11 @ingest @p4p @lan
Feature: UBox E11 USB-Powered Continuous Operation and App-Free Camera Ingest Bridge
  As a Rearview user with a Javiscam UBox E11 mini camera plugged into USB
  I want a local Python ingest bridge that wakes and streams from the camera over Wi-Fi while USB supplies continuous power
  So that I can view a sustained live rearview stream without running the proprietary UBox mobile app or draining the battery

  Background:
    Given the Javiscam UBox E11 USB port provides 5V DC power and battery charging only with no USB UVC or USB data enumeration
    And the UBox E11 is plugged into a 5V USB cable for continuous power
    And the UBox E11 has been paired once to the local 2.4 GHz Wi-Fi network

  Scenario: Clear diagnostic guidance when scanning USB ports for the UBox E11
    Given the user starts the Rearview Bridge Server with "--check-usb" or views the connection diagnostics panel
    When the bridge inspects local USB video capture devices
    Then the bridge should report any standard UVC cameras separately (such as a built-in laptop webcam)
    And the bridge should explicitly explain that the UBox E11 USB cable supplies continuous 5V power only while video ingests wirelessly via the UBox P4P or LAN SHM adapter
    And the bridge should never misidentify the host computer's front-facing webcam as the UBox E11 unless explicitly selected as a simulator fallback

  Scenario: App-free UBox E11 wake-up from Wi-Fi power-save sleep via Dual-Wake
    Given the Rearview Bridge Server is configured with "UBOX_UID" and "UBOX_PASSWORD" from environment variables
    And the UBox E11 is currently in low-power Wi-Fi DTIM sleep mode with no mobile app running
    When a WebXR Rearview client connects or requests stream activation
    Then the UBox P4P adapter should emit 36-byte LAN discovery UDP broadcasts (magic "0x1807", type "0x1301", and 20-byte UID) to port 32762 alongside P4P wake knocks
    And the bridge should transition its status telemetry from "SLEEPING" to "WAKING"
    And within 10 seconds of the camera waking, the bridge should complete the P4P session handshake and transition to "STREAMING"

  Scenario: Decrypting and demuxing UBox P4P KCP + RDT video frames without the UBox app
    Given an active P4P UDP session is established between the Python bridge and the UBox E11 on the residential LAN
    When encrypted P4P video datagrams ("0x0012140a") arrive from the camera
    Then the adapter should decrypt each 16-byte block using the UBox P4P involution cipher
    And reassemble the 24-byte KCP segments in sequence order
    And strip the 32-byte RDT framing header (unit type "0x11" for video) to extract clean Annex-B NAL units (VPS/SPS/PPS, IDR keyframes, and P-frames)

  Scenario: Pure local LAN cloud-free ingest via on-camera Shared Memory reverse-TCP adapter
    Given the user selects "--adapter ubox-shm" for 100% offline LAN operation with SD-card autorun tools installed
    And the bridge opens a TCP listener on the configured local port (default 5555)
    When the UBox E11 wakes and connects outbound via reverse-TCP ("shm_stream --follow --connect")
    Then the bridge should ingest raw H.264 Annex-B NAL units directly from the camera's SysV shared-memory tap:
      | StreamProfile | ShmKey     | Resolution | TargetUseCase                              |
      | sub           | 0x4201009c | 640x360    | Ultra-low-latency peripheral Rearview HUD  |
      | main          | 0x4101009c | 2304x1296  | High-detail zoomed inspection / world panel|
    And the pipeline should operate with zero internet access and zero traffic to UBox cloud servers

  Scenario: Defeating the 28-second idle encoder cutoff for continuous Rearview monitoring
    Given the UBox E11 firmware normally halts its video encoder after ~28 seconds without active viewer keepalives
    And Rearview is actively streaming to an XR headset or glasses
    When the stream runs continuously beyond 30 seconds
    Then the active ingest adapter should maintain periodic P4P keepalives ("p2p_bind" / "P4PSetActiveTimeReq") or automated stream-loop re-arming
    And if an encoder cycle stall occurs, the adapter should automatically re-trigger stream continuation and emit a fresh SPS/PPS + IDR keyframe within 3 seconds

  Scenario: Hardware-agnostic development and fallback via Universal UVC / RTSP Adapter
    Given the user launches the bridge with "--adapter uvc" (or "--adapter test-pattern") when developing without the UBox E11 powered on
    When the Rearview WebXR application connects to port 8765
    Then the bridge should deliver frames using the exact same WebSocket JSON-RPC and binary chunk protocol
    And switching between UBox P4P, UBox LAN SHM, and UVC webcam sources should require zero frontend code changes

  Scenario: Strict isolation of camera UID and password credentials
    Given "UBOX_UID" and "UBOX_PASSWORD" are required for P4P authentication
    When the bridge loads configuration and logs diagnostic telemetry
    Then credentials should only be read from gitignored ".env" files or OS environment variables
    And log outputs and WebSocket status payloads sent to the browser must mask the UID (e.g., "UBOX-****-XXXX") and never expose the device password
