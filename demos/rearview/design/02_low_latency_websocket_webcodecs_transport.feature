@transport @websocket @webcodecs @latency @adb
Feature: Low-Latency WebSocket and WebCodecs Streaming Pipeline for WebXR
  As a Rearview user wearing an AndroidXR headset, Meta Quest, or AR smart glasses
  I want compressed camera frames delivered over TCP WebSockets and hardware-decoded via WebCodecs with zero queue buildup
  So that my spatial rearview mirror reflects real-time motion behind me over both wired ADB tunnels and local Wi-Fi

  Background:
    Given the Rearview Python Bridge Server listens on port 8765
    And the Rearview XR Blocks web client connects via WebSocket ("ws://localhost:8765" or "wss://<lan-host>:8765")

  Scenario: Seamless transport across wired ADB USB reverse tunnels and wireless LAN Secure Contexts
    Given WebXR immersive sessions require a browser Secure Context (HTTPS or localhost)
    When the user connects an AndroidXR headset or smart glasses via USB and runs "adb reverse tcp:8080 tcp:8080" and "adb reverse tcp:8765 tcp:8765"
    Then navigating to "http://localhost:8080/demos/rearview/" should satisfy WebXR Secure Context requirements
    And TCP WebSocket frames on "ws://localhost:8765" should traverse the ADB tunnel without requiring UDP or TURN servers
    When the user instead connects untethered over local Wi-Fi via HTTPS
    Then the client should connect over "wss://<lan-host>:8765" using the exact same binary framing protocol

  Scenario: Browser-compatible codec normalization and hardware WebCodecs decoding
    Given the UBox E11 P4P stream may emit H.265/HEVC NAL units while some headset browsers only hardware-decode H.264 Baseline/Constrained or VP8 in WebCodecs
    When the XR Blocks client completes the initial JSON-RPC capability handshake ("register_client")
    Then the client should report its supported "VideoDecoder.isConfigSupported()" codec list (H.264 Annex-B, HEVC, VP8)
    And if the camera's native codec is supported directly by the headset's "VideoDecoder", the bridge should pass through raw Annex-B frames with zero re-encoding overhead
    And if the headset lacks HEVC support, the bridge should transcode on the host PC in ultra-low-latency zero-B-frame mode ("tune=zerolatency") into H.264/VP8 before transmission

  Scenario: Instant keyframe synchronization on client connect or decoder recovery
    Given the Rearview WebSocket connection opens or recovers from a temporary drop
    When the client subscribes to the rearview stream
    Then the client's "WebCodecsStream" should remain in "WAITING_FOR_KEYFRAME" state and discard leading delta frames
    And the bridge should immediately prepend cached SPS/PPS headers or trigger an IDR keyframe so decoding begins within 1 GOP
    And decoded "VideoFrame" objects should render onto a hardware-accelerated canvas feeding an XR Blocks "xb.VideoStream" and immediately call "frame.close()" to prevent GPU memory leaks

  Scenario: Real-time backpressure and stale-frame dropping to prevent latency drift
    Given a rearview mirror with 2-second delayed video is more dangerous than dropping a frame
    When transient Wi-Fi congestion or XR rendering load causes the bridge send buffer or client "VideoDecoder.decodeQueueSize" to exceed 3 frames
    Then the pipeline should drop queued non-reference/delta frames and fast-forward to the newest IDR keyframe
    And glass-to-glass latency on the local network should never accumulate unbounded buffer lag over time

  Scenario: Dynamic switching between Low-Latency Sub Stream and High-Detail Main Stream
    Given Rearview defaults to the 640x360 Sub profile for minimal latency and crisp peripheral HUD performance
    When the user switches quality mode to "HD Detail" (e.g., when expanding or pinning the panel in World Space)
    Then the client should send a "set_stream_profile" JSON-RPC request ("main", 2304x1296 or configured HD cap)
    And reconfigure "VideoDecoder" cleanly on the next keyframe while preserving the panel's aspect ratio without tearing or crashing the WebXR session
