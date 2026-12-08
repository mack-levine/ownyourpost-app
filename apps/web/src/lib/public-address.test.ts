import { describe, expect, it } from 'vitest';
import { publicAddress } from './public-address';

describe('publicAddress', () => {
  it('refuses private, loopback, link-local, metadata and mapped addresses', () => {
    for (const a of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.20.0.1', '192.168.1.1', '100.64.0.1', '0.0.0.0',
      '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::a00:1', '2002:a00:1::1', 'fec0::1', '2001::a00:1', '::a00:1', 'not an ip']) {
      expect(publicAddress(a), a).toBe(false);
    }
  });

  it('allows ordinary public addresses', () => {
    for (const a of ['93.184.215.14', '1.1.1.1', '2606:4700:4700::1111']) expect(publicAddress(a), a).toBe(true);
  });
});
