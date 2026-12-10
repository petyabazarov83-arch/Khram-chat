const test=require('node:test');
const assert=require('node:assert/strict');
const {QUESTIONS,normalizeAnswer}=require('../miniGame');

test('quiz questions have four options and valid answers',()=>{
 assert.ok(QUESTIONS.length>=5);
 for(const q of QUESTIONS){assert.equal(q.options.length,4);assert.ok(q.answer>=0&&q.answer<4);}
});
test('validates submitted answer index',()=>{
 assert.equal(normalizeAnswer({answerIndex:2}),2);
 assert.throws(()=>normalizeAnswer({answerIndex:4}),/вариантов/);
 assert.throws(()=>normalizeAnswer({answerIndex:'one'}),/вариантов/);
 assert.throws(()=>normalizeAnswer(null),/вариантов/);
});
