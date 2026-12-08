import assert from 'node:assert/strict'
import { callRoute, createContext } from './helpers.mts'

// README.md “Routes and storage”: observed agent status and transition counter
// for the requested session. No assumption about the initial counter value.
const endpoint = '/dsh-scholia/status'
export const cases = {
  async 'status: polling observes the last transition without advancing the counter'() {
    const host = await createContext()
    try {
      const read = async () => {
        const reply = await callRoute(host.plain, endpoint, { sessionId: 'review' })
        assert.equal(reply.ok, true)
        return reply.value
      }
      host.emitStatus('review', 'running')
      const editing = await read()
      assert.equal(editing.status, 'running')
      assert.equal((await read()).seq, editing.seq)
      host.emitStatus('review', 'idle')
      const finished = await read()
      assert.equal(finished.status, 'idle')
      assert.ok(Number.isInteger(finished.seq) && finished.seq > editing.seq)
    } finally {
      await host.dispose()
    }
  },
  async 'status: another session finishing does not end this session’s review'() {
    const host = await createContext()
    try {
      host.emitStatus('reader-a', 'running')
      const before = await callRoute(host.plain, endpoint, { sessionId: 'reader-a' })
      assert.equal(before.ok, true)
      host.emitStatus('reader-b', 'idle')
      const after = await callRoute(host.plain, endpoint, { sessionId: 'reader-a' })
      assert.equal(after.ok, true)
      assert.equal(after.value.status, 'running')
      assert.equal(after.value.seq, before.value.seq)
    } finally {
      await host.dispose()
    }
  },
}
