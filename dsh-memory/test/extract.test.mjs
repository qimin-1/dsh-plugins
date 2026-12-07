import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  extractJson, parseOps, buildConsolidationPrompt, transcriptFrom, textOf, inventoryLine,
  isHarnessInjection,
} from '../lib/extract.js'
import { STORE_USER, STORE_SELF, CORRECTION_DIM } from '../lib/dims.js'

test('bare JSON parses', () => {
  assert.deepEqual(extractJson('{"ops":[]}'), { ops: [] })
})

test('a fenced answer parses', () => {
  const fenced = '```json\n{"ops":[{"op":"add","content":"x"}]}\n```'
  assert.equal(extractJson(fenced).ops.length, 1)
})

test('prose around the object still yields the object', () => {
  const s = 'Sure, here is the answer:\n{"ops":[]}\nHope that helps.'
  assert.deepEqual(extractJson(s), { ops: [] })
})

test('braces inside a string do not end the object early', () => {
  const s = '{"ops":[{"op":"add","content":"uses {curly} braces"}]}'
  const got = extractJson(s)
  assert.equal(got.ops[0].content, 'uses {curly} braces')
})

test('an escaped quote inside a string does not confuse the scanner', () => {
  const s = '{"ops":[{"op":"add","content":"he said \\"stop\\" firmly"}]}'
  const got = extractJson(s)
  assert.equal(got.ops.length, 1)
})

test('garbage yields null instead of throwing', () => {
  assert.equal(extractJson('no json here'), null)
  assert.equal(extractJson(''), null)
  assert.equal(extractJson(null), null)
  assert.equal(extractJson('{unbalanced'), null)
})

test('parseOps accepts the three permitted kinds', () => {
  const answer = JSON.stringify({
    ops: [
      { op: 'add', store: 'memory', dim: '偏好', content: '偏好简短回复' },
      { op: 'update', id: 3, content: '改写后的内容' },
      { op: 'merge', id: 4, content: '补充一句' },
    ],
  })
  const { ops, rejected, hadAnswer } = parseOps(answer)
  assert.equal(hadAnswer, true)
  assert.equal(ops.length, 3)
  assert.equal(ops[0].store, STORE_USER)
  assert.equal(ops[0].dim, '偏好')
  assert.equal(ops[1].id, 3)
  assert.equal(ops[2].op, 'merge')
  assert.equal(rejected.length, 0)
})

test('a delete op is rejected, not silently ignored or coerced', () => {
  const answer = JSON.stringify({ ops: [{ op: 'delete', id: 1 }] })
  const { ops, rejected } = parseOps(answer)
  assert.equal(ops.length, 0)
  assert.equal(rejected.length, 1)
  assert.equal(rejected[0].op, 'delete')
  assert.match(rejected[0].reason, /only add\/update\/merge exist/)
})

test('an add missing its dim lands in 笔记 and an invented one is folded', () => {
  const answer = JSON.stringify({
    ops: [
      { op: 'add', content: '没有维度' },
      { op: 'add', content: '胡编维度', dim: '乱写' },
    ],
  })
  const { ops } = parseOps(answer)
  assert.equal(ops[0].dim, '笔记')
  assert.equal(ops[1].dim, '笔记')
})

test('an add with no store is inferred from the sentence subject', () => {
  const answer = JSON.stringify({
    ops: [
      { op: 'add', content: '用户在用 Ubuntu 26.04' },
      { op: 'add', content: 'I noticed I repeat myself.' },
    ],
  })
  const { ops } = parseOps(answer)
  assert.equal(ops[0].store, STORE_USER)
  assert.equal(ops[1].store, STORE_SELF)
})

test('an explicit self store survives parsing', () => {
  const answer = JSON.stringify({ ops: [{ op: 'add', store: 'self', dim: '成长', content: '学会了先读日志' }] })
  const { ops } = parseOps(answer)
  assert.equal(ops[0].store, STORE_SELF)
  assert.equal(ops[0].dim, '成长')
})

test('update without a usable id is rejected', () => {
  for (const id of [undefined, null, 'abc', 0, -1]) {
    const answer = JSON.stringify({ ops: [{ op: 'update', id, content: 'x' }] })
    const { ops, rejected } = parseOps(answer)
    assert.equal(ops.length, 0, `id ${id} should not produce an op`)
    assert.equal(rejected.length, 1)
  }
})

test('an op with empty content is rejected', () => {
  const answer = JSON.stringify({ ops: [{ op: 'add', content: '   ' }] })
  const { ops, rejected } = parseOps(answer)
  assert.equal(ops.length, 0)
  assert.equal(rejected[0].reason, 'empty content')
})

test('a non-JSON answer reports hadAnswer false so the span is retried', () => {
  const { ops, hadAnswer } = parseOps('I could not find anything worth keeping.')
  assert.deepEqual(ops, [])
  assert.equal(hadAnswer, false)
})

test('an answer with an empty op list is a valid, complete answer', () => {
  const { ops, hadAnswer } = parseOps('{"ops":[]}')
  assert.deepEqual(ops, [])
  assert.equal(hadAnswer, true, 'nothing to keep is different from failing to answer')
})

test('a non-object entry in ops is rejected rather than crashing', () => {
  const { ops, rejected } = parseOps('{"ops":[null,"x",{"op":"add","content":"ok"}]}')
  assert.equal(ops.length, 1)
  assert.equal(rejected.length, 2)
})

test('the prompt states the three operations and forbids deletion', () => {
  const p = buildConsolidationPrompt({ existing: '', transcript: 'x' })
  assert.match(p, /add\s+— a fact/)
  assert.match(p, /update\s+— an existing entry/)
  assert.match(p, /merge\s+— new information/)
  assert.match(p, /There is no delete/)
  assert.match(p, /older corrections are never rewritten/)
})

test('the prompt carries both vocabularies and the subject rule', () => {
  const p = buildConsolidationPrompt({ existing: '', transcript: 'x' })
  assert.match(p, /称呼, 身份, 性格/)
  assert.match(p, /身份, 成长, 关系/)
  assert.match(p, /first person/)
})

test('the prompt includes the existing inventory verbatim', () => {
  const p = buildConsolidationPrompt({
    existing: '1 | memory | 偏好 | 偏好简短回复\n2 | self | 好奇 | I wonder about X',
    transcript: '[User] 你好',
  })
  assert.match(p, /1 \| memory \| 偏好 \| 偏好简短回复/)
  assert.match(p, /2 \| self \| 好奇 \| I wonder about X/)
  assert.match(p, /\[User\] 你好/)
})

test('an empty inventory reads as (empty), not as blank space', () => {
  const p = buildConsolidationPrompt({ existing: '', transcript: 'x' })
  assert.match(p, /=== EXISTING MEMORY.*===\n\(empty\)/)
})

test('inventoryLine collapses newlines so one entry stays one line', () => {
  const line = inventoryLine({ id: 5, store: 'memory', dim: '笔记', content: 'a\nb' })
  assert.equal(line, '5 | memory | 笔记 | a b')
  assert.ok(!line.includes('\n'))
})

test('textOf concatenates text blocks and skips everything else', () => {
  const m = { role: 'assistant', content: [{ type: 'text', text: 'hello' }, { type: 'tool_use', name: 'x' }, { type: 'text', text: 'world' }] }
  assert.equal(textOf(m), 'hello\nworld')
})

test('textOf drops bare acknowledgements', () => {
  for (const t of ['ok', 'OK', 'got it', 'thanks', '好的', '收到', '嗯', '明白']) {
    assert.equal(textOf({ role: 'user', content: [{ type: 'text', text: t }] }), '', `"${t}" should not spend a request`)
  }
  // But a real sentence that merely starts with one still counts.
  assert.equal(textOf({ role: 'user', content: [{ type: 'text', text: '好的，现在改一下配置' }] }), '好的，现在改一下配置')
})

test('transcriptFrom keeps user and assistant turns and drops tool turns', () => {
  const messages = [
    { role: 'user', content: [{ type: 'text', text: '帮我查一下' }] },
    { role: 'assistant', content: [{ type: 'text', text: '好的，我看看' }] },
    { role: 'tool', content: [{ type: 'text', text: 'command output' }] },
    { role: 'user', content: [{ type: 'text', text: '结果如何' }] },
  ]
  const t = transcriptFrom(messages)
  assert.match(t, /\[User\] 帮我查一下/)
  assert.match(t, /\[AI\] 好的，我看看/)
  assert.match(t, /\[User\] 结果如何/)
  assert.ok(!t.includes('command output'))
})

test('transcriptFrom returns empty for a span of pure plumbing', () => {
  assert.equal(transcriptFrom([{ role: 'tool', content: [{ type: 'text', text: 'x' }] }]), '')
  assert.equal(transcriptFrom([]), '')
  assert.equal(transcriptFrom(null), '')
})

test('transcriptFrom drops harness injections by their declared source', () => {
  // The real shape: the harness appends user-role messages that are not the
  // person. Measured on a live session they were 53,430 of 53,503 characters.
  const messages = [
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] },
    { role: 'user', source: { kind: 'agent-instructions' }, content: [{ type: 'text', text: '<system-reminder>workspace rules…' }] },
    { role: 'user', source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: '<system-reminder>A skill is…' }] },
    { role: 'user', source: { kind: 'plugin:notesKb' }, content: [{ type: 'text', text: '<notesKb_pages>…' }] },
    { role: 'user', source: { kind: 'dsh-mnemon' }, content: [{ type: 'text', text: 'MNEMON RUNTIME MEMORY SNAPSHOT' }] },
  ]
  const t = transcriptFrom(messages)
  assert.equal(t, '[User] 你好', 'only the human turn survives')
})

test('transcriptFrom keeps a message that declares no source', () => {
  // Hand-built transcripts (tests, replays, older logs) must behave as before:
  // absent provenance is not evidence of an injection.
  const t = transcriptFrom([{ role: 'user', content: [{ type: 'text', text: '帮我查一下' }] }])
  assert.equal(t, '[User] 帮我查一下')
  assert.equal(isHarnessInjection({ role: 'user' }), false)
  assert.equal(isHarnessInjection({ role: 'user', source: {} }), false)
  assert.equal(isHarnessInjection({ role: 'user', source: { kind: 'user' } }), false)
  assert.equal(isHarnessInjection({ role: 'user', source: { kind: 'time-context' } }), true)
})

test('assistant text is kept even though it carries a produced source', () => {
  // The injection filter is about the user role only: the model's own answers
  // always carry a source and are the whole point of reading the span.
  const t = transcriptFrom([
    { role: 'assistant', source: { kind: 'model', provider: 'x', model: 'y' }, content: [{ type: 'text', text: '我查到了' }] },
  ])
  assert.equal(t, '[AI] 我查到了')
})

test('a correction add is parsed with its dimension intact', () => {
  const answer = JSON.stringify({ ops: [{ op: 'add', store: 'memory', dim: CORRECTION_DIM, content: '不要自动加记忆' }] })
  const { ops } = parseOps(answer)
  assert.equal(ops[0].dim, CORRECTION_DIM)
})

test('the consolidation prompt explains what each dimension means, not just its name', () => {
  // Mirrors AiClient.consolidateMemories: a bare name list misfiles entries
  // (e.g. 环境 = the user's machines vs the project runtime). The meanings must ride.
  const prompt = buildConsolidationPrompt({ existing: '', transcript: '[User] hi' })
  assert.match(prompt, /称呼 = what to call him/)
  assert.match(prompt, /纠正 = what he has corrected you on/)
  assert.match(prompt, /环境 = his devices, network/)
  assert.match(prompt, /存在 = your thinking about/)
  assert.match(prompt, /What the self dimensions mean/)
})

test('the consolidation prompt carries the lean-work-record discipline', () => {
  // Adapted from the reference build's recording discipline (MainActivity.java:18755-18758):
  // four kinds to keep, four to skip, and the "would I need this if it broke" test.
  const prompt = buildConsolidationPrompt({ existing: '', transcript: '[User] hi' })
  assert.match(prompt, /Record only four kinds: decision points, state changes, exceptions, outputs/)
  assert.match(prompt, /repeated successes/)
  assert.match(prompt, /if this went wrong later, would you need to look this entry up/)
})

test('the four-kind discipline is instantiated for server work, not phone work', () => {
  // The categories transfer, but their examples must match this host (deploys/restarts/
  // config edits), and a bare tool call must not be filed as a memory.
  const prompt = buildConsolidationPrompt({ existing: '', transcript: '[User] hi' })
  assert.match(prompt, /This work is on machines and services/)
  assert.match(prompt, /state change = a deploy/)
  assert.match(prompt, /A tool call or a command run is not itself a memory/)
})
