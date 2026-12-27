// Connects the agent to the app: which credentials it may use without seeing them, and a
// stand-in widget for its test requests that may do exactly what was allowed and no more.
import { permissionsOf } from '../runtime/spec.js';
// store: { list(), find(widgetId, credentialId) , lend(widgetId, map), } see services/credentials.js
export function agentEnv({ research, engine, companion = null, store, approve, ask, picture, options, location }) {
  return { research, engine, companion, approve, ask, picture, options, location, credentials: () => store.list().map(({ id, label, type, name, hosts }) => ({ id, label, type, name, hosts })),
    async testWidget(job, { hosts, localNetwork = false, credentials = [], feeds = [], def }) {
      const id = `_test.${job.id}`, map = Object.fromEntries(credentials.map(c => [c.as ?? c.id, c.id])); store.lend(id, map); if (companion?.ready && (localNetwork || feeds.length || credentials.some(c => store.remote(c.id)))) await companion.call('grant.set', { widget: id, hosts, localNetwork, write: false, feeds, credentials: Object.fromEntries(Object.entries(map).filter(([, v]) => store.remote(v))) });
      const p = def && permissionsOf(def); return { id, def: def ?? { credentials: credentials.map(c => ({ id: c.as ?? c.id, label: c.label, hosts: c.hosts })) }, grant: { hosts, localNetwork, write: false, ...(p ? {} : {}) } };
    } };
}
