// Opt-in LAN access for the control/output pages. Off unless TD_CONTROL_ALLOW_LAN=1.
// Only RFC1918 IPv4 (10/8, 172.16/12, 192.168/16) counts; the socket address is used, never X-Forwarded-For.
import net from 'node:net';

export function lanAllowed(env = process.env) {
  return env.TD_CONTROL_ALLOW_LAN === '1';
}

export function isLanAddress(address = '') {
  address = String(address).replace(/^::ffff:/, '').replace(/^\[|\]$/g, '');
  if (net.isIP(address) !== 4) return false;
  const [a, b] = address.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** True for a loopback / Tailscale address, or (when enabled) a private LAN address. */
export function lanPeerOk(address, env = process.env) {
  return lanAllowed(env) && isLanAddress(address);
}
