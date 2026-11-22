import { isUnder, isSessionLogName, newestLog, versionRank } from '../lib/sessionio.js'

const cases = []
const check = (label, actual, expected) => {
  cases.push({ label, ok: actual === expected, actual, expected })
}

// `isUnder` takes the separator explicitly so it can be exercised with posix
// paths on any platform; the default is the host's own. Passing it here keeps
// this probe about the rule rather than about which OS is running the test.
const P = '/'
check('child inside root', isUnder('/a', '/a/b', P), true)
check('sibling sharing a prefix is not inside', isUnder('/a', '/ab', P), false)
check('root equals itself', isUnder('/a', '/a', P), true)
check('trailing separator on root', isUnder('/a/', '/a/b', P), true)
check('deep child', isUnder('/a', '/a/b/c/d', P), true)
check('parent is not inside child', isUnder('/a/b', '/a', P), false)

check('log name v4', isSessionLogName('session.v4.jsonl.zstd'), true)
check('log name plain', isSessionLogName('session.jsonl.zstd'), true)
check('log name v3', isSessionLogName('session.v3.jsonl.zstd'), true)
check('not a log: other file', isSessionLogName('secrets.jsonl.zstd'), false)
check('not a log: txt', isSessionLogName('session.txt'), false)
check('not a log: path', isSessionLogName('a/session.v4.jsonl.zstd'), false)

check('version ranking', versionRank('session.v4.jsonl.zstd'), 4)
check('version ranking none', versionRank('session.jsonl.zstd'), 0)
check('newest wins', newestLog(['session.jsonl.zstd', 'session.v3.jsonl.zstd', 'session.v4.jsonl.zstd']), 'session.v4.jsonl.zstd')
check('newest skips junk', newestLog(['evil.txt', 'session.v2.jsonl.zstd']), 'session.v2.jsonl.zstd')
check('newest of nothing', newestLog(['evil.txt']), null)
check('newest of empty', newestLog([]), null)

let failed = 0
for (const c of cases) {
  if (!c.ok) failed += 1
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.label}${c.ok ? '' : ` (got ${JSON.stringify(c.actual)}, want ${JSON.stringify(c.expected)})`}`)
}
console.log(`\n${cases.length - failed}/${cases.length}`)
process.exit(failed === 0 ? 0 : 1)
