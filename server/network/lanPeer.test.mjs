import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {isLanAddress, lanPeerOk} from './lanPeer.mjs';
import {installTdBrowserControl} from '../tdControl/node-proxy.mjs';

test('isLanAddress covers RFC1918 only', () => {
  for (const ok of ['10.0.0.5', '172.16.0.1', '172.31.255.1', '192.168.1.20', '::ffff:192.168.1.20']) assert.ok(isLanAddress(ok), ok);
  for (const no of ['172.15.0.1', '172.32.0.1', '8.8.8.8', '100.100.0.1', '127.0.0.1', 'fe80::1', '', 'abc']) assert.ok(!isLanAddress(no), no);
});

test('LAN is off unless TD_CONTROL_ALLOW_LAN=1', () => {
  assert.equal(lanPeerOk('192.168.1.20', {}), false);
  assert.equal(lanPeerOk('192.168.1.20', {TD_CONTROL_ALLOW_LAN: '0'}), false);
  assert.equal(lanPeerOk('192.168.1.20', {TD_CONTROL_ALLOW_LAN: '1'}), true);
  assert.equal(lanPeerOk('8.8.8.8', {TD_CONTROL_ALLOW_LAN: '1'}), false);
});

test('control proxy: LAN host and peer allowed only with the flag', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-peer-test-'));
  const tokenFile = path.join(dir, 'token');
  fs.writeFileSync(tokenFile, 'test-token-for-isolated-unit-tests-only-000');
  const res = () => ({code: 200, status(n) { this.code = n; return this; }, json(x) { this.body = x; return this; }, send() { return this; }, type() { return this; }, setHeader() {}, removeHeader() {}, sendFile(f) { this.file = f; }});
  const req = {method: 'GET', originalUrl: '/control/', headers: {host: '192.168.1.10:3000'}, socket: {remoteAddress: '192.168.1.20'}};
  const opts = {bridgeUrl: 'http://100.100.0.2:8767', tokenFile, allowedHosts: ['192.168.1.10:3000']};
  const previous = process.env.TD_CONTROL_ALLOW_LAN;
  try {
    delete process.env.TD_CONTROL_ALLOW_LAN;
    assert.throws(() => installTdBrowserControl({use() {}}, opts), /Invalid TD control allowed Host/);
    process.env.TD_CONTROL_ALLOW_LAN = '1';
    let h;
    installTdBrowserControl({use: x => { h = x; }}, opts);
    const ok = res(); await h(req, ok, () => {}); assert.equal(ok.code, 200); assert.ok(ok.file);
    const wan = res(); await h({...req, socket: {remoteAddress: '8.8.8.8'}}, wan, () => {}); assert.equal(wan.code, 403);
    const badHost = res(); await h({...req, headers: {host: '192.168.1.99:3000'}}, badHost, () => {}); assert.equal(badHost.code, 403);
  } finally {
    if (previous === undefined) delete process.env.TD_CONTROL_ALLOW_LAN; else process.env.TD_CONTROL_ALLOW_LAN = previous;
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
