import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  USER_DIMS, SELF_DIMS, normalizeUser, normalizeSelf, normalizeFor,
  inferStore, isValidStore, STORE_USER, STORE_SELF, CORRECTION_DIM,
} from '../lib/dims.js'

test('the two dimension ladders have the documented lengths', () => {
  assert.equal(USER_DIMS.length, 13)
  assert.equal(SELF_DIMS.length, 10)
  assert.ok(USER_DIMS.includes(CORRECTION_DIM))
  // 纠正 exists only on the user side: an agent correcting itself is 成长.
  assert.ok(!SELF_DIMS.includes(CORRECTION_DIM))
})

test('every user dimension passes through unchanged', () => {
  for (const d of USER_DIMS) assert.equal(normalizeUser(d), d)
})

test('every self dimension passes through unchanged', () => {
  for (const d of SELF_DIMS) assert.equal(normalizeSelf(d), d)
})

test('legacy labels fold the way the old build mapped them', () => {
  assert.equal(normalizeUser('画像'), '性格')
  assert.equal(normalizeUser('工作'), '工作方式')
  assert.equal(normalizeUser('经验'), '笔记')
  assert.equal(normalizeUser('其他'), '笔记')
  assert.equal(normalizeUser(''), '笔记')
  assert.equal(normalizeUser(null), '笔记')
})

test('an invented label lands in 笔记 rather than growing the vocabulary', () => {
  assert.equal(normalizeUser('随机想法'), '笔记')
  assert.equal(normalizeUser('  偏好  '), '偏好')
})

test('an invented self label lands in 身份', () => {
  assert.equal(normalizeSelf('梦想'), '身份')
  assert.equal(normalizeSelf(null), '身份')
})

test('normalizeFor dispatches on store', () => {
  // 情感 exists in both ladders, so it survives either way.
  assert.equal(normalizeFor(STORE_USER, '情感'), '笔记')
  assert.equal(normalizeFor(STORE_SELF, '情感'), '情感')
  assert.equal(normalizeFor(STORE_USER, '偏好'), '偏好')
})

test('first person in English means the agent is talking about itself', () => {
  assert.equal(inferStore('I tend to over-explain before getting to the point.'), STORE_SELF)
  assert.equal(inferStore("I've been using ripgrep for this."), STORE_SELF)
  assert.equal(inferStore('My own note about today.'), STORE_SELF)
  assert.equal(inferStore('me, on the topic of naming'), STORE_SELF)
})

test('first person in Chinese means the same, but 我们 does not', () => {
  assert.equal(inferStore('我今天学到一个教训'), STORE_SELF)
  assert.equal(inferStore('我们要在周五前交付'), STORE_USER)
})

test('anything else belongs to the user store', () => {
  assert.equal(inferStore('用户偏好简短回复'), STORE_USER)
  assert.equal(inferStore('He prefers short answers.'), STORE_USER)
  // A sentence that merely contains "I" is not first person.
  assert.equal(inferStore('The user said I should be brief.'), STORE_USER)
  assert.equal(inferStore(''), STORE_USER)
  assert.equal(inferStore(null), STORE_USER)
})

test('store validity is strict: unknown names are rejected, not coerced', () => {
  assert.ok(isValidStore(STORE_USER))
  assert.ok(isValidStore(STORE_SELF))
  assert.ok(!isValidStore('user'))
  assert.ok(!isValidStore('asst:order'))
  assert.ok(!isValidStore(null))
})
