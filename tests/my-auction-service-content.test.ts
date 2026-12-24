import assert from 'node:assert/strict';
import test from 'node:test';
import { enabledServices, services, serviceQuestions, serviceContent } from '../src/react-app/pages/myAuctionServiceContent.ts';

test('disabling bidding removes it from the service list and FAQ without hiding other services', () => {
  const previous = services.bid.enabled;
  try {
    services.bid.enabled = false;
    assert.equal(enabledServices().some(service => service.id === 'bid'), false);
    assert.equal(serviceQuestions().some(item => item.question.includes(services.bid.name)), false);
    assert.equal(enabledServices().length, 7);
    assert.ok(enabledServices().some(service => service.id === 'eviction'));
  } finally { services.bid.enabled = previous; }
});

test('all-in-one-only presale is hidden with its parent service', () => {
  const previous = services.allinone.enabled;
  try {
    services.allinone.enabled = false;
    assert.equal(enabledServices().some(service => service.id === 'presale'), false);
  } finally { services.allinone.enabled = previous; }
});

test('confirmed prices preserve separate tax treatment and third-party provider', () => {
  assert.deepEqual(serviceContent.allinone.plans.map(plan => [plan.price, plan.tax]), [
    ['550,000원', '부가세 포함'], ['1,100,000원', '부가세 포함'], ['2,200,000원', '부가세 포함'],
  ]);
  assert.equal(serviceContent.allinone.fee.minimum, '2,000,000원');
  assert.equal(serviceContent.allinone.fee.tax, '부가세 별도');
  assert.equal(services.bid.price, '120,000원');
  assert.equal(services.bid.tax, '부가세 포함');
  assert.equal(serviceContent.eviction.provider, '법무법인 명승');
  assert.equal(services.eviction.href, 'https://lawitgo.com/diagnosis/session3');
});

test('unconfirmed rate and compensation claims are absent from public configuration', () => {
  const text = JSON.stringify({ services, serviceContent, questions: serviceQuestions() });
  assert.doesNotMatch(text, /0\.9%|0\.7%|100%|전부 보상|리스크 제로|평생 무료|영구 무료|200여|40여|자산관리회사 보유/);
  assert.equal(enabledServices().length, 8);
});
