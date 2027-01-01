// Native CLI activity is a view-only projection; canonical history stays unchanged.
export function projectCliActivityMessages(messages, activity, chatId) {
  if (!activity || activity.chatId !== chatId || activity.waiting || activity.uncertain
    || typeof activity.runId !== 'string' || !activity.runId) return messages;
  const id = `ui-cli-progress:${chatId}:${activity.runId}`;
  if (messages.some(message => message.id === id)) return messages;
  return [...messages, { id, role:'assistant', status:'streaming', content:'',
    createdAt:messages.at(-1)?.createdAt || 0 }];
}
