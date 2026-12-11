import assert from 'node:assert/strict';
const body = `تم استلام مبلغ 10.00 جنيه من 01010288060؛
المسجل بإسم nagy sayed rashad sawy
على رقم محفظتك 01004879295 بتاريخ 23:46 26-12-10.
رصيدك الحالي: 185.06 جنيه
رقم العملية: 026735489736
تقدر تتابع كل مصروفاتك من تاريخ المعاملات على أبلكيشن أنا فودافون http://vf.eg/vfcash`;
const p = {
  accept: /(?:استلمت|تم استلام|حصلت على|received)[^]{0,60}?(?:EGP|ج\.م|جنيه)/i,
  reject: /(?:أرسلت|تم إرسال|sent|سحبت|بدلت|اشتريت|failed|فشل)/i,
  amount: /([\d,]+(?:\.\d{1,2})?)\s*(?:EGP|ج\.م|جنيه)|(?:EGP|ج\.م|جنيه)\s*([\d,]+(?:\.\d{1,2})?)/i,
  ref: /(?:رقم العملية|عملية رقم|ref(?:erence)?(?:\s*no\.?)?|id)\s*[:#]?\s*([A-Z0-9]{4,20})/i,
  sender: /(?:من|from)\s*(?:ال)?(?:رقم\s*)?([01]\d{10})/,
};
const normalize = value => String(value || '').toLocaleLowerCase('en').replace(/[^\p{L}\p{N}]/gu, '');
const amountMatch = body.match(p.amount);
const refMatch = body.match(p.ref);
const senderMatch = body.match(p.sender);
assert.equal(p.accept.test(body), true, 'inbound deposit should be accepted');
assert.equal(p.reject.test(body), false, 'balance line must not reject a valid deposit');
assert.equal(Number.parseFloat((amountMatch?.[1] || amountMatch?.[2] || '').replace(/,/g, '')), 10);
assert.equal(refMatch?.[1], '026735489736');
assert.equal(senderMatch?.[1], '01010288060');
assert.equal(normalize('VF-Cash'), normalize('VF Cash'));
console.log('PASS: Vodafone Cash sample parsed successfully.');
