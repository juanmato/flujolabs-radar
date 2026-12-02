// Exportación OCEL 2.0 (formato JSON).
import type { Db } from './db'
import { all } from './store'

interface OcelAttrType {
  name: string
  type: 'string' | 'float' | 'time'
}

export interface Ocel2 {
  objectTypes: { name: string; attributes: OcelAttrType[] }[]
  eventTypes: { name: string; attributes: OcelAttrType[] }[]
  objects: { id: string; type: string; attributes: { name: string; time: string; value: string }[]; relationships: { objectId: string; qualifier: string }[] }[]
  events: { id: string; type: string; time: string; attributes: { name: string; value: string | number }[]; relationships: { objectId: string; qualifier: string }[] }[]
}

const EPOCH = '1970-01-01T00:00:00.000Z'

export function exportOcel(db: Db): Ocel2 {
  const processNames = new Map(all<{ id: string; name: string }>(db, 'SELECT id, name FROM process').map((r) => [String(r.id), String(r.name)]))

  const objRows = all<{ ocel_id: string; ocel_type: string; label: string; rea_role: string; process_id: string | null }>(db, 'SELECT * FROM object ORDER BY ocel_type, label')
  const objRels = new Map<string, { objectId: string; qualifier: string }[]>()
  for (const r of all<{ source_id: string; target_id: string; ocel_qualifier: string }>(db, 'SELECT * FROM object_object')) {
    const l = objRels.get(r.source_id) ?? []
    l.push({ objectId: r.target_id, qualifier: r.ocel_qualifier })
    objRels.set(r.source_id, l)
  }
  const objects = objRows.map((o) => {
    const attributes = [
      { name: 'label', time: EPOCH, value: String(o.label) },
      { name: 'rea_role', time: EPOCH, value: String(o.rea_role) }
    ]
    if (o.process_id) attributes.push({ name: 'process', time: EPOCH, value: processNames.get(o.process_id) ?? o.process_id })
    return { id: String(o.ocel_id), type: String(o.ocel_type), attributes, relationships: objRels.get(o.ocel_id) ?? [] }
  })
  const objTypeNames = [...new Set(objRows.map((o) => String(o.ocel_type)))]
  const objectTypes = objTypeNames.map((name) => ({
    name,
    attributes: [
      { name: 'label', type: 'string' as const },
      { name: 'rea_role', type: 'string' as const },
      ...(name === 'case' ? [{ name: 'process', type: 'string' as const }] : [])
    ]
  }))

  const evRows = all<{ ocel_id: string; ocel_type: string; ocel_time: string; duration_s: number | null; level: string; process_id: string | null; origin: string }>(
    db,
    'SELECT ocel_id, ocel_type, ocel_time, duration_s, level, process_id, origin FROM event ORDER BY ocel_time, ocel_id'
  )
  const rels = new Map<string, { objectId: string; qualifier: string }[]>()
  for (const r of all<{ event_id: string; object_id: string; ocel_qualifier: string }>(db, 'SELECT * FROM event_object')) {
    const l = rels.get(r.event_id) ?? []
    l.push({ objectId: r.object_id, qualifier: r.ocel_qualifier })
    rels.set(r.event_id, l)
  }
  const attrs = new Map<string, { name: string; value: string }[]>()
  for (const r of all<{ event_id: string; name: string; value: string | null }>(db, 'SELECT * FROM event_attribute')) {
    const l = attrs.get(r.event_id) ?? []
    l.push({ name: String(r.name), value: r.value === null ? '' : String(r.value) })
    attrs.set(r.event_id, l)
  }
  const parents = new Map(all<{ parent_event_id: string; child_event_id: string }>(db, 'SELECT * FROM event_derivation').map((r) => [r.child_event_id, r.parent_event_id]))

  const typeAttrs = new Map<string, Map<string, OcelAttrType['type']>>()
  const events = evRows.map((e) => {
    const list: { name: string; value: string | number }[] = [
      { name: 'level', value: e.level },
      { name: 'origin', value: e.origin }
    ]
    if (e.duration_s !== null && e.duration_s !== undefined) list.push({ name: 'duration_s', value: Number(e.duration_s) })
    if (e.process_id) list.push({ name: 'process', value: processNames.get(e.process_id) ?? e.process_id })
    const parent = parents.get(e.ocel_id)
    if (parent) list.push({ name: 'parent_event', value: parent })
    for (const a of attrs.get(e.ocel_id) ?? []) {
      const n = Number(a.value)
      list.push({ name: a.name, value: a.name === 'clipboard_changes' && Number.isFinite(n) ? n : a.value })
    }
    const ta = typeAttrs.get(e.ocel_type) ?? new Map<string, OcelAttrType['type']>()
    for (const a of list) ta.set(a.name, typeof a.value === 'number' ? 'float' : 'string')
    typeAttrs.set(e.ocel_type, ta)
    return { id: String(e.ocel_id), type: String(e.ocel_type), time: String(e.ocel_time), attributes: list, relationships: rels.get(e.ocel_id) ?? [] }
  })
  const eventTypes = [...typeAttrs.entries()].map(([name, m]) => ({ name, attributes: [...m.entries()].map(([n, t]) => ({ name: n, type: t })) }))

  return { objectTypes, eventTypes, objects, events }
}
