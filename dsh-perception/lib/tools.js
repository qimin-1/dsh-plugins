/**
 * The single `perception` tool exposed to the model.
 *
 * Seven actions mirror the Android original: tree / read / add / update /
 * delete / archive / restore. `delete` never destroys data - it snapshots the
 * whole subtree into the archive, from where the UI (or `restore`) can bring
 * it back. Permanent deletion exists only in the web UI.
 */
import { typeOf } from './store.js'

const ACTIONS = ['tree', 'read', 'add', 'update', 'delete', 'archive', 'restore']

function text(value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

function branchText(store, id, maxNodes = 5000) {
  const root = store.get(id)
  if (!root) return ''
  const lines = [`#${root.id} ${root.title || ''}`]
  let shown = 1
  let truncated = false
  const walk = (parentId, depth) => {
    for (const node of store.children(parentId)) {
      if (shown >= maxNodes) {
        truncated = true
        return
      }
      lines.push(`${'  '.repeat(depth)}#${node.id} ${node.title || ''}`)
      shown++
      walk(node.id, depth + 1)
    }
  }
  walk(root.id, 1)
  const total = store.countSubtree(root.id)
  if (truncated || total > shown) {
    lines.push(`… (+${Math.max(0, total - shown)} more nodes in this branch - read by id or walk deeper)`)
  }
  return lines.join('\n')
}

function treeSummary(store, config) {
  const skeleton = store.skeleton({
    maxNodes: config.treeMaxNodes || 5000,
    budgetTokens: config.treeBudgetTokens || 200000,
  })
  return {
    success: true,
    tree: skeleton.text || '(the map is empty - create the first node with add)',
    node_count: skeleton.total,
    note: `Filing standard: node #${skeleton.frameworkId} (_framework) - read it before adding/editing, and file everything by it. It is fixed (read-only for tools).`,
  }
}

function nodeView(store, id) {
  const node = store.get(id)
  if (!node) return { success: false, error: `no node with id=${id}` }
  return {
    success: true,
    id: node.id,
    path: store.pathOf(node.id),
    title: node.title || '',
    content: node.content || '',
    type: typeOf(node.content),
    children: store.children(node.id).map(k => ({ id: k.id, title: k.title || '', type: typeOf(k.content) })),
    updated_at: node.updatedAt,
  }
}

export function createPerceptionTool(store, config = {}) {
  return {
    name: 'perception',
    description:
      'Your environment knowledge map about this user - a hierarchical record of everything worth knowing, ' +
      'kept so you can recall it cheaply in later conversations (a skeleton of titles is already injected into your context each round). ' +
      'What goes in: anything - machines and their OS/disks/network/accounts, services and their ports/versions/status, ' +
      'projects and their layout and backups, apps and what they hold (contacts with names/character/habits/history/events, groups, payments), ' +
      'files and their contents, people, places, routines, promises. ' +
      'A node = a short title + the detail in content. Titles carry the skeleton; content carries the substance. ' +
      'The standard\'s appendix examples are illustrations from different environments, not observations - never create a node just because an example shows one. ' +
      'The filing standard (4 data forms, 4 tree levels, one node format, three filing questions) lives in the root node titled _framework: ' +
      'read it before your first add/update in a conversation and file everything by it; it is attached in full whenever you create a top-level node. ' +
      'That node is fixed (read-only for everyone, you included): you can read it, but never edit, rename, delete it, or add children under it. ' +
      'Actions: tree = the title map with ids (pass parent=<id> to walk just that branch when the map is big); ' +
      'read = one node\'s detail (id); add = new node under parent (parent 0/omitted = top level; title required); ' +
      'update = rewrite a node\'s title/content (id); delete = remove a node and its whole subtree (it moves to the archive; restoring brings it back, so correcting the map never loses anything); ' +
      'archive = list deleted subtrees (use offset to page back through older ones); restore = move an archived subtree back into the map (archive_id; it then leaves the archive). ' +
      'Only the user can permanently delete archive entries; you cannot. ' +
      '**Write all titles and content in English** - for the same meaning English costs 30-50% fewer tokens, and this map is injected into your context. ' +
      'Proper nouns (host names, app names, people, places, document titles) stay exactly as they are. ' +
      'Never write a password, token or private key into a node - record where the credential lives (file path / env var name), not its value.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'What to do.' },
        id: { type: 'integer', description: 'Node id (read / update / delete).' },
        parent: { type: 'integer', description: 'For add: parent node id; 0 or omitted = top level. For tree: show only this node\'s branch.' },
        title: { type: 'string', description: 'For add/update: short label of the node.' },
        content: { type: 'string', description: 'For add/update: the detail (English).' },
        archive_id: { type: 'integer', description: 'For restore: the archive row id shown by action=archive.' },
        limit: { type: 'integer', description: 'For archive: how many rows to list, default 20, max 100.' },
        offset: { type: 'integer', description: 'For archive: skip this many of the newest rows.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => text(value),
    },
    async execute(args) {
      const a = args && typeof args === 'object' ? args : {}
      const action = String(a.action || '').trim()
      try {
        if (action === 'tree') {
          const parent = Number(a.parent) || 0
          if (parent !== 0) {
            if (!store.get(parent)) return { success: false, error: `no node with id=${parent}` }
            return {
              success: true,
              tree: branchText(store, parent, config.treeMaxNodes || 5000),
              node_count: store.countSubtree(parent),
              note: `Branch rooted at #${parent}.`,
            }
          }
          return treeSummary(store, config)
        }
        if (action === 'read') {
          const id = Number(a.id) || 0
          if (!id) return { success: false, error: 'read needs id (see action=tree)' }
          return nodeView(store, id)
        }
        if (action === 'add') {
          const parent = Number(a.parent) || 0
          const node = store.add(parent, a.title, a.content)
          const result = { success: true, id: node.id, path: store.pathOf(node.id) }
          if (parent === 0 && node.id !== store.frameworkId()) {
            const fw = store.get(store.frameworkId())
            result.filing_standard_note =
              'You created a TOP-LEVEL node (an L1 domain). The universal filing framework is attached in full - ' +
              'check this new root against its L1 hints (hosts / services / projects / apps.<app> / persons / events / tasks / files / inbox). ' +
              'The hints are scaffolding, not a closed set: the three filing questions decide, and older layouts (system/device/media) stay valid where they are.'
            result.filing_standard = fw ? fw.content : ''
          }
          return result
        }
        if (action === 'update') {
          const id = Number(a.id) || 0
          if (!id) return { success: false, error: 'update needs id' }
          const patch = {}
          if (a.title !== undefined) patch.title = a.title
          if (a.content !== undefined) patch.content = a.content
          const node = store.update(id, patch)
          return { success: true, id: node.id, path: store.pathOf(node.id) }
        }
        if (action === 'delete') {
          const id = Number(a.id) || 0
          if (!id) return { success: false, error: 'delete needs id' }
          const r = store.removeSubtree(id)
          return { success: true, archive_id: r.archiveId, deleted_nodes: r.count, path: r.path }
        }
        if (action === 'archive') {
          const limit = Number(a.limit) || 20
          const offset = Number(a.offset) || 0
          return { success: true, ...store.listArchive(limit, offset) }
        }
        if (action === 'restore') {
          const id = Number(a.archive_id) || 0
          if (!id) return { success: false, error: 'restore needs archive_id' }
          const r = store.restore(id)
          return { success: true, restored_nodes: r.restored, parent_id: r.parentId, moved_to_top: r.moved }
        }
        return { success: false, error: `unknown action "${action}" (expected ${ACTIONS.join(' / ')})` }
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}
