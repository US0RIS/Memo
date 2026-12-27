// Credentials of services. Two places, chosen by the person:
//  session    in the memory of this page only, gone when the app closes
//  companion  in the vault on their computer; this app keeps the name and the hosts, no secret
// Widgets get a credential only through a link the person made ("lend").
export class CredentialStore {
  #secrets = new Map();
  constructor(saved = { items: [], links: {} }, { save = () => {}, companion = null } = {}) { this.items = saved.items.map(c => ({ ...c })); this.links = structuredClone(saved.links ?? {}); this.save = save; this.companion = companion; this.lent = new Map(); }
  get saved() { return { items: this.items.filter(c => c.where === 'companion').map(({ id, label, type, name, prefix, hosts, where }) => ({ id, label, type, name, prefix, hosts, where })), links: this.links }; }
  list() { return this.items.map(c => ({ ...c, ready: c.where === 'companion' ? !!this.companion?.ready : this.#secrets.has(c.id) })); }
  get(id) { return this.list().find(c => c.id === id) ?? null; } remote(id) { return this.items.find(c => c.id === id)?.where === 'companion'; }
  async set({ id, label, type, name, prefix, hosts, where, secret }) {
    const had = this.items.find(c => c.id === id); if (secret !== undefined && (!secret || /[\r\n]/.test(secret))) throw new Error('This key is empty or contains a line break'); if (had && secret === undefined && hosts.some(h => !had.hosts.includes(h))) throw new Error('Enter the key again to use it with other hosts'); if (!had && secret === undefined && type !== 'oauth2') throw new Error('The key is missing'); const c = { id, label, type, name, prefix, hosts, where };
    if (where === 'companion') { if (!this.companion?.ready) throw new Error('The companion is not connected'); await this.companion.call('credentials.set', { id, label, type, name, prefix, hosts, secret }); this.#secrets.delete(id); } else { if (type === 'oauth2') throw new Error('Signing in with OAuth needs the companion'); if (secret !== undefined) this.#secrets.set(id, secret); if (had?.where === 'companion' && this.companion?.ready) await this.companion.call('credentials.remove', { id }); }
    this.items = [...this.items.filter(x => x.id !== id), c]; this.save(this.saved); return c;
  }
  async remove(id) { const c = this.items.find(x => x.id === id); if (!c) return; if (c.where === 'companion') { if (!this.companion?.ready) throw new Error('Connect the companion first, so that the key is deleted there too'); await this.companion.call('credentials.remove', { id }); } this.#secrets.delete(id); this.items = this.items.filter(x => x.id !== id); for (const l of Object.values(this.links)) for (const [k, v] of Object.entries(l)) if (v === id) delete l[k]; this.save(this.saved); }
  link(widget, credential, id) { (this.links[widget] ??= {})[credential] = id; if (!id) delete this.links[widget][credential]; this.save(this.saved); } unlink(widget) { delete this.links[widget]; this.save(this.saved); } lend(widget, map) { this.lent.set(widget, map); }
  linked(widget) { return this.lent.get(widget) ?? this.links[widget] ?? {}; }
  find(widget, credential) { const map = this.linked(widget), id = Object.hasOwn(map, credential) ? map[credential] : null, c = id && this.items.find(x => x.id === id); if (!c) return null; if (c.where === 'companion') return { ...c, id: credential, remote: true }; const secret = this.#secrets.get(id); return secret === undefined ? null : { ...c, id: credential, secret }; }
  clearSession() { this.#secrets.clear(); }
}
