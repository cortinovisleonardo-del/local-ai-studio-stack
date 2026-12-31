// SL Multitasker: group chats. Several characters and a narrator in one scene, each with a secret of their own.
// A group chat is a normal chat with chat.group = { cast: [character id], scene, narrator: bool, secrets: { id: text } }.
// Each reply names its writer in m.by.
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.SLMultitaskerGroup = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";
  const NARRATOR = "@narrator", MIN_CAST = 2, MAX_CAST = 5, MAX_REPLIES = 4; // replies to one message
  const SPLIT = "[[your part]]"; // what everyone knows comes before it, what only this character knows after it
  const SL = () => root.SLMultitasker;
  const userName = () => SL()?.me().name || "User";
  const narrator = { id: NARRATOR, name: "Narrator", hue: 45, tagline: "", libs: [], starters: [], prompt:
    "You are the narrator. In one short paragraph, describe what happens now: the place, sounds, objects, and what {{user}} finds when they look at or do something. Speak for minor people if needed. Never write dialogue or decisions for the characters who are present or for {{user}}. Move the scene forward with something new, but never state the hidden truth or point at who is lying: only show what a person in the scene could see or hear." };

  // Everyone who can speak. A character that was deleted since is left out.
  function members(chat, get = SL().get) {
    const g = chat.group, ids = Array.isArray(g.cast) ? g.cast : [];
    return [...ids.map(id => get(id)).filter((p, i) => p.id === ids[i]), ...(g.narrator ? [narrator] : [])];
  }
  const member = (chat, id) => id === NARRATOR ? narrator : SL().get(id);
  // What the chat page shows as "the character" of a group chat.
  const persona = chat => ({ id: chat.id, name: members(chat).filter(p => p !== narrator).map(p => p.name).join(", ") || "Group chat", hue: 45, tagline: String(chat.group.scene || ""), category: "", prompt: "", libs: [], starters: [], altGreetings: [], temp: 0.8, max: 2048 });

  // Which members a text names, in that order. Any word of a name counts, unless two members share it.
  function named(text, cast) {
    const words = p => [...new Set(p.name.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])].filter(w => w.length > 2 && !/^(the|and|von|van|del|der|della|mrs|miss)$/.test(w));
    const count = {};
    for (const p of cast) for (const w of words(p)) count[w] = (count[w] || 0) + 1;
    const said = String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    return cast.map(p => ({ id: p.id, at: Math.min(...words(p).filter(w => count[w] === 1).map(w => said.indexOf(w)).filter(i => i >= 0)) }))
      .filter(x => x.at < Infinity).sort((a, b) => a.at - b.at).map(x => x.id);
  }

  // The chat as one shared transcript. Thinking and secrets are never part of it.
  const history = (chat, messages) => messages.map(m => m.content ? { ...m, role: "user", content: `${m.role === "user" ? userName() : m.by ? member(chat, m.by).name : "Narrator"}: ${m.content}` } : m);

  // One member as the character for SLMultitasker.prepareRequest, which fits it all into the model's context.
  function speaker(chat, id, cast = members(chat)) {
    const p = cast.find(x => x.id === id) || narrator, g = chat.group, secret = String(g.secrets?.[id] || "").trim();
    return { ...p, category: "", prompt: [
      `This is a scene with several people. Present: ${cast.filter(x => x !== narrator).map(x => x.name).join(", ")} and {{user}}, who is played by the human.`,
      g.scene && `The scene: ${g.scene}`,
      SPLIT, p.prompt,
      secret && (p === narrator ? `The hidden truth, which only you know. Keep every detail consistent with it, but never tell it:\n${secret}`
        : `Your secret. Nobody else knows it:\n${secret}\nProtect it as your character would: dodge, lie or change the subject. Don't admit it because someone asks. Give it up only when you are cornered with proof.`),
    ].filter(Boolean).join("\n\n") };
  }

  // One system message and one user message: the same start for every speaker, so the model server can reuse what it
  // has already read, and no model trips over several replies in a row. Only the end changes with the speaker.
  function shape(messages, p) {
    const system = messages[0]?.role === "system" ? messages[0].content : "", [shared, own] = system.includes(SPLIT) ? system.split(SPLIT) : ["", system];
    const rest = messages.filter(m => m.role !== "system"), text = m => typeof m.content === "string" ? m.content : m.content[0].text;
    const pictures = rest.flatMap(m => Array.isArray(m.content) ? m.content.slice(1) : []);
    const content = [`${rest.length ? `The conversation so far:\n\n${rest.map(text).join("\n\n")}` : "The scene is about to begin."}`,
      `---\nWho you are now: ${p.name}\n\n${own.trim()}`,
      `Write only the next message of ${p.name}, in the language of the conversation, in under 120 words. React to what was said last and don't repeat what others said. Don't start with a name, and never write for anyone else.`].join("\n\n");
    return [...(shared.trim() ? [{ role: "system", content: shared.trim() }] : []), { role: "user", content: pictures.length ? [{ type: "text", text: content }, ...pictures] : content }];
  }

  // Small models like to go on as somebody else, or to sign their message.
  const nameLine = p => `[*_\\s]*${p.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[*_]*\\s*:[*_]*`;
  const stops = (p, cast) => [userName(), ...cast.filter(x => x !== p).map(x => x.name)].slice(0, 4).map(n => `\n${n}:`); // some servers take no more than 4
  function tidy(text, p, cast) {
    const own = String(text).replace(new RegExp(`^${nameLine(p)}\\s*`, "iu"), "");
    const at = own.search(new RegExp(`\\n(?:${[{ name: userName() }, ...cast.filter(x => x.id !== p.id)].map(nameLine).join("|")})`, "iu"));
    return (at > 0 ? own.slice(0, at) : own).trim();
  }

  const spokenSince = chat => chat.messages.slice(chat.messages.findLastIndex(m => m.role === "user") + 1).filter(m => m.by && m.content).map(m => m.by);

  // Who answers the last message: whoever it names, otherwise the model decides.
  async function pick(chat, ask) {
    const cast = members(chat), said = chat.messages.findLast(m => m.role === "user")?.content || "", direct = named(said, cast);
    if (direct.length) return direct;
    try {
      const names = cast.map(p => p.name), chosen = await ask(names);
      const ids = [...new Set(chosen)].map(n => cast.find(p => p.name === n)?.id).filter(Boolean);
      if (ids.length) return ids;
    } catch (e) { if (e.name === "AbortError") throw e; }
    return cast.filter(p => p !== narrator).map(p => p.id).slice(0, 3); // a server without structured replies
  }
  const pickRequest = (chat, names) => ({
    messages: [{ role: "system", content: `This is a scene with several people. Present: ${names.join(", ")}. ${chat.group.scene || ""}` },
      { role: "user", content: `${history(chat, chat.messages.filter(m => m.content && !m.comfyImage).slice(-6)).map(m => m.content.slice(0, 600)).join("\n\n")}\n\n---\nWho should speak next, in which order? ${names.includes("Narrator") ? "When the last message is an action or looks at something, the Narrator answers first. When it is speech, only characters answer. " : ""}A question to everyone is answered by everyone. Otherwise choose the one or two with the best reason to react. Reply with JSON.` }],
    response_format: { type: "json_schema", json_schema: { name: "speakers", schema: { type: "object", properties: { speakers: { type: "array", items: { type: "string", enum: names }, minItems: 1, maxItems: 3 } }, required: ["speakers"] } } },
  });

  // After a reply: whoever is still waiting, then whoever that reply spoke to. Everyone speaks once at most.
  function next(chat, last, queue) {
    const cast = members(chat), spoken = spokenSince(chat);
    if (spoken.length >= MAX_REPLIES) return null;
    return [...queue, ...(last.by === NARRATOR ? [] : named(last.content, cast))].find(id => !spoken.includes(id) && cast.some(p => p.id === id)) || null;
  }

  // The scene and the secrets are written together, truth first, so that they fit each other.
  function plotRequest(cast, idea) {
    const str = { type: "string" }, people = cast.filter(p => p !== narrator);
    return {
      messages: [{ role: "user", content: `Plan a scene for a roleplay in which ${userName()} (the human player) meets these characters:\n\n${people.map(p => `${p.name}: ${p.tagline}\n${SL().fill(p.prompt, p.name, userName()).slice(0, 700)}`).join("\n\n")}\n\nIdea from the player: ${idea || "a murder mystery"}\n\nReturn JSON in the language of the idea, with:\n- truth: what really happened or is really going on, who is behind it, why, and three clues that can be found. If there is a crime, one of the characters above did it.\n- secrets: one for each character, addressed to them as "You ...". What they did, saw or hide. It must fit the truth. Only the guilty one knows they are guilty. The others each know one small piece of it, or hide something harmless that looks suspicious.\n- scene: what everybody can see at the start: the place, what has happened, who each character is here and why they are present. Under 110 words. Never hint at the truth or the secrets.` }],
      response_format: { type: "json_schema", json_schema: { name: "plot", schema: { type: "object", properties: { truth: str, secrets: { type: "object", properties: Object.fromEntries(people.map(p => [p.name, str])), required: people.map(p => p.name) }, scene: str }, required: ["truth", "secrets", "scene"] } } },
    };
  }

  return { NARRATOR, MIN_CAST, MAX_CAST, narrator, members, member, persona, named, history, speaker, shape, stops, tidy, pick, pickRequest, next, plotRequest };
});
