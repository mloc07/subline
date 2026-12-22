import test from 'node:test';
import assert from 'node:assert/strict';
import { notifyAndroidHostState, parseLaunchFlags } from './nativeBridge';

test('parseLaunchFlags parses overlay, native, and autostart flags accurately', () => {
  assert.deepEqual(parseLaunchFlags(''), {
    overlay: false,
    nativeHost: false,
    autostart: false,
  });

  assert.deepEqual(parseLaunchFlags('?overlay=1&native=1&autostart=1'), {
    overlay: true,
    nativeHost: true,
    autostart: true,
  });

  assert.deepEqual(parseLaunchFlags('?overlay=true&native=false&autostart=0'), {
    overlay: true,
    nativeHost: false,
    autostart: false,
  });
});

test('notifyAndroidHostState forwards status and displayMode safely and tolerates absent or throwing host', () => {
  const calls: Array<[string, string]> = [];
  notifyAndroidHostState('listening', 'vi', {
    onStateChanged: (status, mode) => {
      calls.push([status, mode]);
    },
  });
  assert.deepEqual(calls, [['listening', 'vi']]);

  // Must not throw when host is undefined or throws
  assert.doesNotThrow(() => notifyAndroidHostState('idle', 'bilingual', undefined));
  assert.doesNotThrow(() =>
    notifyAndroidHostState('error', 'en', {
      onStateChanged: () => {
        throw new Error('Detached');
      },
    }),
  );
});
