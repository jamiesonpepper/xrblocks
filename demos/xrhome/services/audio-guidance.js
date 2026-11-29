/**
 * services/audio-guidance.js
 * Accessibility & spatial audio narration helpers for XRHome.
 * Translates 3D spatial poses, Home Assistant device states, color/temperature values,
 * and room summaries into clear, natural spoken guidance for users with vision impairments.
 */

import * as THREE from 'three';

const _camPos = new THREE.Vector3();
const _camForward = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _worldUp = new THREE.Vector3(0, 1, 0);
const _toTarget = new THREE.Vector3();

/**
 * Strips emojis, pictographs, and awkward UI punctuation so Web Speech TTS
 * reads clean, natural sentences.
 */
export function cleanSpeechText(text) {
    if (!text || typeof text !== 'string') return '';
    return text
        // Remove common emoji ranges and variation selectors
        .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}\u{200D}]/gu, ' ')
        // Replace UI separators with natural pauses
        .replace(/[•|·]/g, ', ')
        .replace(/°\s*F\b/gi, ' degrees Fahrenheit')
        .replace(/°\s*C\b/gi, ' degrees Celsius')
        .replace(/\b(\d{3,4})\s*K\b/g, '$1 Kelvin')
        .replace(/\s+([,.;!?])/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Converts a hue angle (0-360) into a clear, human-friendly color name.
 */
export function describeHueName(hue) {
    const h = ((Number(hue) % 360) + 360) % 360;
    if (h < 15 || h >= 345) return 'red';
    if (h < 30) return 'red-orange';
    if (h < 45) return 'orange';
    if (h < 60) return 'amber';
    if (h < 78) return 'yellow';
    if (h < 105) return 'lime green';
    if (h < 150) return 'green';
    if (h < 175) return 'teal';
    if (h < 195) return 'cyan';
    if (h < 220) return 'sky blue';
    if (h < 255) return 'blue';
    if (h < 275) return 'indigo';
    if (h < 300) return 'purple';
    if (h < 325) return 'magenta';
    return 'pink';
}

/**
 * Converts a color temperature in Kelvin to a descriptive warmth label.
 */
export function describeColorTempName(kelvin) {
    const k = Number(kelvin);
    if (isNaN(k)) return 'white';
    if (k <= 2200) return 'candlelight amber';
    if (k <= 3000) return 'warm white';
    if (k <= 3900) return 'soft neutral white';
    if (k <= 4900) return 'neutral white';
    if (k <= 5900) return 'daylight';
    return 'cool daylight';
}

/**
 * Formats a temperature reading cleanly for TTS.
 */
export function formatSpokenTemperature(val, unit = '°F') {
    if (val === undefined || val === null || isNaN(Number(val))) return 'unknown temperature';
    const u = String(unit || '').toUpperCase();
    const isFahrenheit = u.includes('F');
    const num = Number(val);
    const formatted = isFahrenheit ? Math.round(num) : (Math.round(num * 10) / 10);
    return `${formatted} degrees ${isFahrenheit ? 'Fahrenheit' : 'Celsius'}`;
}

/**
 * Formats dishwasher / oven duration values into natural spoken English.
 */
export function formatSpokenDuration(val, unit) {
    if (!val || val === 'unknown' || val === 'unavailable') return null;

    let totalSeconds = null;
    if (typeof val === 'string' && (val.includes('T') || val.includes('-'))) {
        const d = new Date(val);
        if (!isNaN(d.getTime())) {
            totalSeconds = Math.max(0, Math.floor((d.getTime() - Date.now()) / 1000));
        }
    }

    if (totalSeconds === null) {
        const num = Number(val);
        if (isNaN(num)) return String(val);
        const u = String(unit || '').toLowerCase();
        if (u === 's' || u === 'seconds' || u === 'sec') {
            totalSeconds = num;
        } else if (u === 'min' || u === 'minutes' || u === 'm') {
            totalSeconds = num * 60;
        } else if (u === 'h' || u === 'hours') {
            totalSeconds = num * 3600;
        } else {
            totalSeconds = num > 300 ? num : num * 60;
        }
    }

    if (totalSeconds < 60) {
        return 'less than a minute';
    }

    const totalMinutes = Math.floor(totalSeconds / 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;

    const hrPart = hours > 0 ? `${hours} ${hours === 1 ? 'hour' : 'hours'}` : '';
    const minPart = minutes > 0 ? `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}` : '';

    if (hrPart && minPart) return `${hrPart} and ${minPart}`;
    return hrPart || minPart;
}

/**
 * Expands Home Assistant Litter-Robot status codes for clear speech.
 */
export function expandLitterRobotStatus(rawStatus) {
    if (!rawStatus || rawStatus === 'unknown' || rawStatus === 'unavailable') return 'ready';
    const s = String(rawStatus).trim().toLowerCase();
    const map = {
        rdy: 'ready',
        ccc: 'clean cycle complete',
        ccp: 'clean cycle in progress',
        cd: 'cat detected',
        csf: 'cat sensor fault',
        csi: 'cat sensor interrupted',
        cst: 'cat sensor timing',
        df1: 'waste drawer almost full, 2 cycles left',
        df2: 'waste drawer almost full, 1 cycle left',
        dfs: 'waste drawer full',
        dhf: 'dump and home position fault',
        dpf: 'dump position fault',
        ec: 'empty cycle in progress',
        hpf: 'home position fault',
        off: 'off',
        offline: 'offline',
        otf: 'overtorque fault',
        p: 'paused',
        pd: 'pinch detect fault',
        pwrd: 'powering down',
        pwru: 'powering up',
        scf: 'cat sensor fault at startup',
        sdf: 'waste drawer full at startup',
        spf: 'pinch detect fault at startup',
        docked: 'ready',
        cleaning: 'cleaning'
    };
    return map[s] || String(rawStatus).replace(/_/g, ' ');
}

/**
 * Formats an HVAC mode string into natural spoken English.
 */
export function describeHvacMode(rawMode) {
    const m = String(rawMode || '').toLowerCase().trim();
    if (m === 'heat') return 'Heat';
    if (m === 'cool') return 'Cool';
    if (m === 'heat_cool') return 'Heat and Cool';
    if (m === 'auto') return 'Auto';
    if (m === 'fan_only') return 'Fan Only';
    if (m === 'dry') return 'Dry';
    if (m === 'off') return 'Off';
    return m ? m.replace(/_/g, ' ') : 'unknown';
}

/**
 * Computes a natural spoken spatial direction and distance from the user's current
 * head pose to a target 3D world position.
 *
 * @param {THREE.Vector3|{x:number,y:number,z:number}} targetPos
 * @param {THREE.Camera|null} camera
 * @param {Object} [options]
 * @param {boolean} [options.isOccluded]
 * @param {boolean} [options.isPassThroughOccluded]
 * @returns {string}
 */
export function describeSpatialLocation(targetPos, camera, options = {}) {
    if (!targetPos) return '';

    const tx = targetPos.x ?? 0;
    const ty = targetPos.y ?? 0;
    const tz = targetPos.z ?? 0;

    if (!camera || typeof camera.getWorldPosition !== 'function' || typeof camera.getWorldDirection !== 'function') {
        return options.isOccluded || options.isPassThroughOccluded ? 'behind a wall' : '';
    }

    try {
        camera.getWorldPosition(_camPos);
        camera.getWorldDirection(_camForward);
    } catch (_) {
        return '';
    }

    _toTarget.set(tx - _camPos.x, ty - _camPos.y, tz - _camPos.z);
    const totalDist = _toTarget.length();

    // Flatten forward vector onto horizontal XZ plane for intuitive left/right guidance
    const fwdXZ = new THREE.Vector3(_camForward.x, 0, _camForward.z);
    if (fwdXZ.lengthSq() < 0.0001) {
        fwdXZ.set(0, 0, -1);
    } else {
        fwdXZ.normalize();
    }
    _camRight.crossVectors(fwdXZ, _worldUp).normalize();

    const horizVec = new THREE.Vector3(_toTarget.x, 0, _toTarget.z);
    const horizDist = horizVec.length();

    let dirPhrase = 'right here';
    if (horizDist >= 0.15) {
        const forwardDot = horizVec.dot(fwdXZ);
        const rightDot = horizVec.dot(_camRight);
        const angleDeg = THREE.MathUtils.radToDeg(Math.atan2(rightDot, forwardDot));
        const absAngle = Math.abs(angleDeg);

        if (absAngle <= 20) {
            dirPhrase = 'straight ahead';
        } else if (absAngle <= 65) {
            dirPhrase = angleDeg > 0 ? 'ahead and to your right' : 'ahead and to your left';
        } else if (absAngle <= 115) {
            dirPhrase = angleDeg > 0 ? 'to your right' : 'to your left';
        } else if (absAngle <= 155) {
            dirPhrase = angleDeg > 0 ? 'behind you to the right' : 'behind you to the left';
        } else {
            dirPhrase = 'directly behind you';
        }
    }

    let distPhrase = '';
    if (totalDist < 0.75) {
        distPhrase = "within arm's reach";
    } else if (totalDist < 10.0) {
        const rounded = Math.round(totalDist * 10) / 10;
        const distStr = Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
        distPhrase = `about ${distStr} ${rounded === 1 ? 'meter' : 'meters'} away`;
    } else {
        distPhrase = `about ${Math.round(totalDist)} meters away`;
    }

    const dy = _toTarget.y;
    let elevPhrase = '';
    if (dy > 0.9) {
        elevPhrase = 'overhead';
    } else if (dy > 0.42) {
        elevPhrase = 'above eye level';
    } else if (dy < -0.55) {
        elevPhrase = 'near the floor';
    } else if (dy < -0.35) {
        elevPhrase = 'below eye level';
    }

    const parts = [dirPhrase, distPhrase];
    if (elevPhrase) parts.push(elevPhrase);
    if (options.isOccluded || options.isPassThroughOccluded) {
        parts.push('behind a wall');
    }

    return parts.filter(Boolean).join(', ');
}

/**
 * Produces a rich, natural spoken description of a VirtualLight3D card or Home Assistant device.
 *
 * @param {Object} vlOrDevice - VirtualLight3D instance or Home Assistant device object
 * @param {Object} [options]
 * @param {boolean} [options.includeArea=false]
 * @param {boolean} [options.includeControlsHint=false]
 * @returns {string}
 */
export function describeDeviceState(vlOrDevice, options = {}) {
    if (!vlOrDevice) return 'Unknown device.';

    const isVL = ('realDevice' in vlOrDevice) || ('labelText' in vlOrDevice) || ('isLightingGroup' in vlOrDevice);
    const dev = isVL ? vlOrDevice.realDevice : vlOrDevice;
    const isGroup = !!(isVL && vlOrDevice.isLightingGroup);

    const name = cleanSpeechText(
        (isVL ? vlOrDevice.labelText : null) ||
        dev?.name ||
        dev?.id ||
        vlOrDevice.originalLabel ||
        'Device'
    );
    const area = dev?.area || vlOrDevice.area || null;
    const areaPhrase = (options.includeArea && area && area !== 'Other') ? ` in ${cleanSpeechText(area)}` : '';

    // Unpaired placeholder card
    if (isVL && !isGroup && !dev && !vlOrDevice.linkedNodeId) {
        const cat = (vlOrDevice.category || 'device').replace(/_/g, ' ');
        return `${name}, unpaired ${cat}. Select Pair Device to link it to Home Assistant.`;
    }

    // Lighting group
    if (isGroup) {
        const count = Array.isArray(vlOrDevice.memberIds) ? vlOrDevice.memberIds.length : 0;
        const isOn = !!vlOrDevice.isOn;
        const brightness = vlOrDevice.brightness ?? 100;
        const lockText = vlOrDevice.isPositionLocked ? 'Position locked.' : 'Position unlocked.';
        if (isOn) {
            return `${name}${areaPhrase}. On, ${brightness} percent brightness across ${count} ${count === 1 ? 'device' : 'devices'}. ${lockText}`;
        }
        return `${name}${areaPhrase}. Off, ${count} ${count === 1 ? 'device' : 'devices'}. ${lockText}`;
    }

    const domain = (dev?.domain || (dev?.id ? dev.id.split('.')[0] : '') || vlOrDevice.category || '').toLowerCase();
    const cat = (vlOrDevice.category || domain || '').toLowerCase();
    const attrs = dev?.attributes || {};
    const rawState = String(dev?.state || '').toLowerCase();
    const isOn = isVL ? !!vlOrDevice.isOn : !!(dev?.isOn || rawState === 'on');

    // Door Lock
    if (domain === 'lock' || (cat.includes('lock') && !cat.includes('garage'))) {
        const isJammed = rawState === 'jammed';
        const isLocked = rawState === 'locked' || (rawState === '' && isOn);
        const statePhrase = isJammed ? 'Warning, lock is jammed' : (isLocked ? 'locked' : 'unlocked');
        const batt = dev?.battery ?? attrs.battery_level ?? attrs.battery;
        let battPhrase = '';
        if (batt !== null && batt !== undefined && !isNaN(Number(batt))) {
            battPhrase = Number(batt) <= 20 ? ` Low battery at ${Math.round(batt)} percent.` : ` Battery ${Math.round(batt)} percent.`;
        }
        const hint = options.includeControlsHint ? ` Select ${isLocked ? 'Unlock' : 'Lock'} Door to toggle.` : '';
        return `${name}${areaPhrase}. Currently ${statePhrase}.${battPhrase}${hint}`;
    }

    // Garage Door / Cover
    if (domain === 'cover' || domain === 'garage_door' || cat.includes('garage') || cat.includes('cover')) {
        const stateMap = {
            open: 'open',
            closed: 'closed',
            opening: 'currently opening',
            closing: 'currently closing',
            stopped: 'stopped'
        };
        const statePhrase = stateMap[rawState] || rawState || 'closed';
        const pos = dev?.current_position ?? attrs.current_position;
        const posPhrase = (pos !== null && pos !== undefined && pos > 0 && pos < 100) ? `, at ${Math.round(pos)} percent` : '';
        const obsPhrase = (dev?.obstruction || attrs.obstruction_detected || attrs.obstruction)
            ? ' Warning: obstruction detected.'
            : '';
        const hint = options.includeControlsHint ? ' Controls available to open, close, or stop.' : '';
        return `${name}${areaPhrase}. Currently ${statePhrase}${posPhrase}.${obsPhrase}${hint}`;
    }

    // Thermostat / Climate
    if (domain === 'climate' || cat.includes('climate') || cat.includes('thermostat')) {
        const mode = describeHvacMode(dev?.state || attrs.hvac_mode || 'off');
        const tempUnit = attrs.temperature_unit || attrs.unit_of_measurement ||
            ((attrs.min_temp > 40 || (dev?.temperature && dev.temperature > 40)) ? '°F' : '°C');
        const curTemp = attrs.current_temperature ?? dev?.current_temperature;
        const targetTemp = attrs.temperature ?? attrs.target_temperature ?? attrs.setpoint ?? dev?.temperature;
        const lowTemp = attrs.target_temp_low ?? dev?.target_temp_low;
        const highTemp = attrs.target_temp_high ?? dev?.target_temp_high;
        const action = attrs.hvac_action;

        const details = [`Mode ${mode}`];
        if (curTemp !== null && curTemp !== undefined && !isNaN(Number(curTemp))) {
            details.push(`currently ${formatSpokenTemperature(curTemp, tempUnit)}`);
        }
        if (mode === 'Heat and Cool' && lowTemp !== null && lowTemp !== undefined && highTemp !== null && highTemp !== undefined) {
            details.push(`heat target ${formatSpokenTemperature(lowTemp, tempUnit)}, cool target ${formatSpokenTemperature(highTemp, tempUnit)}`);
        } else if (mode !== 'Off' && targetTemp !== null && targetTemp !== undefined && !isNaN(Number(targetTemp))) {
            details.push(`target ${formatSpokenTemperature(targetTemp, tempUnit)}`);
        }
        if (action && action !== 'off' && action !== 'idle') {
            details.push(`currently ${action}`);
        }
        return `${name}${areaPhrase}. ${details.join(', ')}.`;
    }

    // Robot Vacuum
    if (domain === 'vacuum' || cat === 'vacuum') {
        const vacState = (dev?.state || 'docked').replace(/_/g, ' ');
        const batt = dev?.battery ?? attrs.battery_level ?? attrs.battery;
        const battPhrase = (batt !== null && batt !== undefined) ? ` Battery ${Math.round(batt)} percent.` : '';
        const speed = dev?.fanSpeed || attrs.fan_speed;
        const speedPhrase = speed ? ` Suction ${speed}.` : '';
        const alertPhrase = attrs.water_shortage ? ' Alert: refill water tank.' : '';
        return `${name}${areaPhrase}. Currently ${vacState}.${battPhrase}${speedPhrase}${alertPhrase}`;
    }

    // Dishwasher
    if (domain === 'dishwasher' || cat === 'dishwasher') {
        const dState = String(attrs.status || dev?.state || 'ready').replace(/_/g, ' ').toLowerCase();
        const rawCycle = attrs.cycle || attrs.current_cycle;
        const cyclePhrase = (rawCycle && rawCycle !== 'unknown' && rawCycle !== 'unavailable')
            ? `, ${String(rawCycle).replace(/_/g, ' ')} cycle`
            : '';
        const remTime = formatSpokenDuration(attrs.remaining_time || attrs.total_time, attrs.remaining_time_unit || attrs.total_time_unit);
        const timePhrase = remTime
            ? (attrs.remaining_time ? `, ${remTime} remaining` : `, estimated ${remTime}`)
            : '';
        const doorPhrase = attrs.door_open ? ' Door is open.' : '';
        const rinsePhrase = attrs.rinse_refill_needed ? ' Rinse aid refill needed.' : '';
        return `${name}${areaPhrase}. Status ${dState}${cyclePhrase}${timePhrase}.${doorPhrase}${rinsePhrase}`;
    }

    // Oven / Stove / Microwave
    if (domain === 'oven' || cat === 'oven') {
        const oState = String(attrs.operating_state || attrs.job_state || dev?.state || 'ready').replace(/_/g, ' ').toLowerCase();
        const details = [`Status ${oState}`];
        if (attrs.mode && attrs.mode !== 'unknown' && attrs.mode !== 'others') {
            details.push(`${String(attrs.mode).replace(/_/g, ' ')} mode`);
        }
        if (attrs.setpoint !== undefined && attrs.setpoint !== null && !isNaN(Number(attrs.setpoint))) {
            const spUnit = attrs.setpoint_unit || '°C';
            const spVal = String(spUnit).toUpperCase().includes('F')
                ? Math.round(Number(attrs.setpoint))
                : Math.round((Number(attrs.setpoint) * 9 / 5) + 32);
            details.push(`set to ${spVal} degrees Fahrenheit`);
        }
        if (attrs.completion_time && attrs.completion_time !== 'unknown' && attrs.completion_time !== 'unavailable') {
            const compDate = new Date(attrs.completion_time);
            if (!isNaN(compDate.getTime()) && compDate.getTime() > Date.now()) {
                const rem = formatSpokenDuration(attrs.completion_time);
                if (rem) details.push(`completes in ${rem}`);
            }
        }
        const warnings = [];
        if (attrs.door_open) warnings.push('Oven door is open.');
        if (attrs.child_lock) warnings.push('Child lock is on.');
        const lampOn = attrs.lamp_state && !['off', 'false', '0', 'unavailable', 'unknown'].includes(String(attrs.lamp_state).toLowerCase());
        if (lampOn) warnings.push('Oven lamp is on.');
        return `${name}${areaPhrase}. ${details.join(', ')}.${warnings.length ? ' ' + warnings.join(' ') : ''}`;
    }

    // Litter-Robot
    if (domain === 'litter_robot' || cat === 'litter_robot') {
        const statusText = expandLitterRobotStatus(attrs.status || dev?.state || 'ready');
        const details = [`Status ${statusText}`];
        if (attrs.litter_level !== undefined && attrs.litter_level !== null) {
            details.push(`litter level ${attrs.litter_level} percent${attrs.litter_level < 20 ? ', low' : ''}`);
        }
        if (attrs.waste_drawer !== undefined && attrs.waste_drawer !== null) {
            details.push(`waste drawer ${attrs.waste_drawer} percent${attrs.waste_drawer >= 80 ? ', nearly full' : ''}`);
        }
        return `${name}${areaPhrase}. ${details.join(', ')}.`;
    }

    // Camera
    if (domain === 'camera' || cat.includes('camera') || cat.includes('doorbell')) {
        if (isVL && vlOrDevice.isViewingCamera) {
            if (vlOrDevice.cameraStreamError) return `${name}${areaPhrase}. Live video stream unavailable.`;
            if (vlOrDevice.isWebRtcConnected) return `${name}${areaPhrase}. Live video feed active.`;
            return `${name}${areaPhrase}. Connecting to live video stream.`;
        }
        const hint = options.includeControlsHint ? ' Select View to start live feed.' : '';
        return `${name}${areaPhrase}. Camera ready.${hint}`;
    }

    // Sensor
    if (domain === 'sensor') {
        const val = dev?.state ?? 'unknown';
        const unit = attrs.unit_of_measurement ? ` ${cleanSpeechText(attrs.unit_of_measurement)}` : '';
        return `${name}${areaPhrase}. Reading is ${val}${unit}.`;
    }

    // Smart Light
    if (domain === 'light' || cat.includes('light') || cat.includes('lamp')) {
        if (!isOn) {
            const hint = options.includeControlsHint ? ' Select toggle to turn on.' : '';
            return `${name}${areaPhrase}. Currently off.${hint}`;
        }
        const brightness = isVL ? (vlOrDevice.brightness ?? dev?.brightness ?? 100) : (dev?.brightness ?? 100);
        const parts = [`On, at ${Math.round(brightness)} percent brightness`];
        if (attrs.rgb_color && Array.isArray(attrs.rgb_color) && isVL && vlOrDevice.currentHue !== undefined) {
            parts.push(`color ${describeHueName(vlOrDevice.currentHue)}`);
        } else if (isVL && vlOrDevice.colorTemp) {
            parts.push(`${describeColorTempName(vlOrDevice.colorTemp)}, ${vlOrDevice.colorTemp} Kelvin`);
        } else if (attrs.color_temp_kelvin) {
            parts.push(`${describeColorTempName(attrs.color_temp_kelvin)}, ${attrs.color_temp_kelvin} Kelvin`);
        }
        return `${name}${areaPhrase}. ${parts.join(', ')}.`;
    }

    // Switch / Plug
    if (domain === 'switch' || cat.includes('switch') || cat.includes('plug')) {
        return `${name}${areaPhrase}. Currently ${isOn ? 'on' : 'off'}.`;
    }

    // Generic fallback
    const fallbackState = dev?.state ? String(dev.state).replace(/_/g, ' ') : (isOn ? 'on' : 'off');
    return `${name}${areaPhrase}. Status ${fallbackState}.`;
}

/**
 * Generates an initial or on-demand spoken summary of the home's restored devices,
 * prioritizing security alerts (unlocked doors, open garage, heating oven) first.
 */
export function describeHomeSummary(virtualLights = [], smartHome = null) {
    const paired = (virtualLights || []).filter(vl => vl && (vl.realDevice || vl.linkedNodeId || vl.isLightingGroup));
    if (paired.length === 0) {
        return 'No saved smart devices in this space yet. Select Start Scan on the HUD to detect devices around you, or open the Room and Device Menu.';
    }

    const areas = new Set();
    const securityAlerts = [];
    const activeAppliances = [];
    let lightsOn = 0;

    for (const vl of paired) {
        const dev = vl.realDevice;
        const name = cleanSpeechText(vl.labelText || dev?.name || 'Device');
        if (dev?.area && dev.area !== 'Other') areas.add(dev.area);

        const domain = (dev?.domain || (dev?.id ? dev.id.split('.')[0] : '') || vl.category || '').toLowerCase();
        const state = String(dev?.state || '').toLowerCase();

        if (domain === 'lock') {
            if (state === 'jammed') securityAlerts.push(`${name} is jammed`);
            else if (state === 'unlocked' || (!state && !vl.isOn)) securityAlerts.push(`${name} is unlocked`);
        } else if (domain === 'cover' || domain === 'garage_door') {
            if (dev?.obstruction) securityAlerts.push(`${name} has an obstruction detected`);
            else if (state === 'open' || state === 'opening') securityAlerts.push(`${name} is open`);
        } else if (domain === 'oven') {
            const oState = String(dev?.attributes?.operating_state || state).toLowerCase();
            if (oState.includes('heat') || oState.includes('run') || oState.includes('bake')) {
                activeAppliances.push(`${name} is heating`);
            }
        } else if (domain === 'dishwasher') {
            const dState = String(dev?.attributes?.status || state).toLowerCase();
            if (dState.includes('run') || dState.includes('wash') || dState.includes('active')) {
                activeAppliances.push(`${name} is running`);
            }
        } else if (domain === 'vacuum' && state === 'cleaning') {
            activeAppliances.push(`${name} is cleaning`);
        } else if ((domain === 'light' || domain === 'switch') && !vl.isLightingGroup && vl.isOn) {
            lightsOn++;
        }
    }

    const parts = [];
    const areaCount = areas.size;
    parts.push(
        areaCount > 0
            ? `Restored ${paired.length} saved ${paired.length === 1 ? 'device' : 'devices'} across ${areaCount} ${areaCount === 1 ? 'room' : 'rooms'}.`
            : `Restored ${paired.length} saved ${paired.length === 1 ? 'device' : 'devices'}.`
    );

    if (securityAlerts.length > 0) {
        parts.push(`Attention: ${securityAlerts.slice(0, 3).join(', ')}.`);
    }
    if (activeAppliances.length > 0) {
        parts.push(`${activeAppliances.slice(0, 2).join(', ')}.`);
    }
    if (lightsOn > 0) {
        parts.push(`${lightsOn} ${lightsOn === 1 ? 'light or switch is' : 'lights and switches are'} currently on.`);
    }

    return parts.join(' ');
}

/**
 * Describes newly detected physical devices from Vision scanning along with their
 * spatial directions relative to the user's current head pose.
 */
export function describeDetectedDevices(newlySpawnedCards = [], camera = null) {
    if (!newlySpawnedCards || newlySpawnedCards.length === 0) return '';

    const count = newlySpawnedCards.length;
    const items = newlySpawnedCards.slice(0, 3).map(card => {
        const name = cleanSpeechText(card.labelText || card.originalLabel || 'Device');
        const loc = describeSpatialLocation(card.position, camera);
        return loc ? `${name}, ${loc}` : name;
    });

    const remainder = count > 3 ? `, and ${count - 3} more` : '';
    const intro = count === 1 ? 'Detected 1 new device:' : `Detected ${count} new devices:`;
    return `${intro} ${items.join('; ')}${remainder}. Stop scanning when ready to pair.`;
}
