import test from 'node:test';
import assert from 'node:assert/strict';
import { AnnouncementTraffic } from '../src/announcement-traffic.mjs';

test('announcement pacing starts on first usable connection, survives reconnect, and caps native leases',()=>{
 let now=100;const traffic=new AnnouncementTraffic({now:()=>now,random:()=>0.5});
 assert.equal(traffic.observe([{state:'BACKOFF',lastConnection:5}]),false);
 now+=600000;assert.equal(traffic.snapshot().phase,'BOOTING');
 assert.equal(traffic.observe([{state:'READY',lastConnection:6}]),true);
 assert.equal(traffic.interval(15000,{maxIntervalMs:30000}),15000);
 now+=180000;assert.equal(traffic.snapshot().phase,'SYNCHING');assert.equal(traffic.interval(30000),60000);
 now+=420000;traffic.observe([{state:'READY',lastConnection:7}]);assert.equal(traffic.snapshot().phase,'NORMAL');assert.equal(traffic.interval(30000),90000);assert.ok(traffic.interval(15000,{maxIntervalMs:30000})<=30000);
 now-=10000;assert.equal(traffic.snapshot().phase,'NORMAL');
});

test('adaptive participant silence doubles one sampled regime, capped at the 75 second renewal ceiling', () => {
  let elapsed = 0;
  const traffic = new AnnouncementTraffic({ now: () => elapsed, random: () => 0.5 });
  traffic.observe([{ state: 'READY', lastConnection: 10 }]);
  const renewal = heardOthers => traffic.renewal(15000, { heardOthers, maxIntervalMs: 75000 });
  for (const [at, heard, quiet] of [[0,15000,30000], [180000,30000,60000], [600000,45000,75000]]) {
    elapsed = at;
    assert.equal(renewal(true), heard);
    assert.equal(renewal(false), quiet);
    assert.equal(renewal(false), quiet);
    assert.equal(renewal(true), heard);
  }
});
