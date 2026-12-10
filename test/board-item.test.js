const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeBoardItem}=require('../boardItem');

test('normalizes shared board item text and emoji',()=>{
 const item=normalizeBoardItem({title:'План поездки',detail:'Собрать вещи',emoji:'🧳',extra:'ignored'});
 assert.deepEqual(item,{title:'План поездки',detail:'Собрать вещи',emoji:'🧳'});
 assert.equal([...normalizeBoardItem({title:'x'.repeat(150)}).title].length,100);
 assert.throws(()=>normalizeBoardItem({title:'   '}),/название/);
});
