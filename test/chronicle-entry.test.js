const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeChronicleEntry}=require('../chronicleEntry');

test('normalizes a chronicle entry',()=>{
 const entry=normalizeChronicleEntry({title:'Первая встреча',detail:'Нашли общий язык',emoji:'✨',kind:'event',eventDate:'2026-12-10'});
 assert.equal(entry.kind,'event');
 assert.equal(entry.eventDate,'2026-12-10');
});
test('rejects missing title and invalid date',()=>{
 assert.throws(()=>normalizeChronicleEntry({title:'',eventDate:'2026-12-10'}),/название/);
 assert.throws(()=>normalizeChronicleEntry({title:'Встреча',eventDate:'вчера'}),/дату/);
});
