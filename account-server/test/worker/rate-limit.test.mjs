// Which address a request is counted against (clientNetwork in index.js).

import assert from 'node:assert/strict';
import test from 'node:test';

import { clientNetwork } from '../../worker/src/index.js';

const from = (ip) => clientNetwork(new Request('https://app.example.test/', { headers: ip ? { 'CF-Connecting-IP': ip } : {} }));

test('an IPv4 address is counted as itself', () => {
    assert.equal(from('192.0.2.7'), '192.0.2.7');
    assert.equal(from(null), 'unknown');
});

test('every address in one IPv6 /64 shares a limit, however it is written', () => {
    const network = '2001:db8:1:2::/64';
    for (const ip of ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::1', '2001:DB8:1:2:ffff::', '2001:0db8:0001:0002:0:0:0:9']) {
        assert.equal(from(ip), network, ip);
    }
    assert.equal(from('2001:db8::1'), '2001:db8:0:0::/64');
    assert.equal(from('::1'), '0:0:0:0::/64');
});

test('different networks have different limits', () => {
    assert.notEqual(from('2001:db8:1:2::1'), from('2001:db8:1:3::1'));
});
