// fetcher({tool, args, confirmed}, {signal, slotId}) returns the decoded host result.
// Slot state is ephemeral. Keep one broker per answer and reset removed slots.
export function createToolBroker({ fetcher, onChange = () => {} }) {
  const slots = new Map();
  const entitiesByRef = new Map();
  const idle = Object.freeze({ status: "idle" });
  let sequence = 0;

  function getState(id) {
    return slots.get(id)?.state ?? idle;
  }

  function release(id) {
    const slot = slots.get(id);
    if (!slot) return;
    slots.delete(id);
    slot.controller.abort();
    for (const ref of slot.refs) {
      const entry = entitiesByRef.get(ref);
      entry.owners.delete(id);
      if (!entry.owners.size) entitiesByRef.delete(ref);
    }
  }

  function publish(id, slot, state) {
    slot.state = state;
    onChange(id, state);
    return state;
  }

  async function invoke(id, { tool, args = {}, confirmed = false }) {
    const request = structuredClone({ tool, args, confirmed: confirmed === true });
    release(id);
    const slot = { seq: ++sequence, request, controller: new AbortController(), refs: new Set() };
    slots.set(id, slot);
    publish(id, slot, { status: "loading", tool });
    let result;
    try {
      result = await fetcher(structuredClone(request), { signal: slot.controller.signal, slotId: id });
    } catch {
      result = { status: "error", error: "request_failed" };
    }
    if (slots.get(id)?.seq !== slot.seq) return getState(id);
    if (!["error", "confirmation_required", "success"].includes(result?.status))
      result = { status: "error", error: "invalid_response" };
    if (result.status === "success") {
      const entities = result.entities ?? [];
      if (!Array.isArray(entities) || entities.some(e => typeof e?.refId !== "string" || !e.refId))
        return publish(id, slot, { status: "error", tool, error: "invalid_entities" });
      for (const entity of entities) {
        const entry = entitiesByRef.get(entity.refId) ?? { entity, owners: new Set() };
        entry.owners.add(id);
        entitiesByRef.set(entity.refId, entry);
        slot.refs.add(entity.refId);
      }
    }
    return publish(id, slot, { ...result, tool });
  }

  return {
    invoke,
    getState,
    retry(id) {
      const slot = slots.get(id);
      if (slot?.state.status !== "error") return Promise.resolve(getState(id));
      return invoke(id, { ...slot.request, confirmed: false });
    },
    reset(id) {
      release(id);
      onChange(id, idle);
    },
    getEntity: ref => entitiesByRef.get(ref)?.entity,
    listEntities: () => Array.from(entitiesByRef.values(), entry => entry.entity),
  };
}
