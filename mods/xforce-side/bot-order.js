// Older profiles predate the explicit flag. A disabled schedule never changes the bot's role.
export const isAutomationBot = bot => bot.automationBot === true ||
  (bot.automationBot == null && bot.name === "avistar");

export function orderedBots(bots, saved) {
  const order = Array.isArray(saved) ? saved : [];
  const at = bot => {
    const index = order.indexOf(bot.name);
    return index < 0 ? order.length : index;
  };
  return [...bots].sort((a,b) =>
    Number(isAutomationBot(a)) - Number(isAutomationBot(b)) || at(a) - at(b));
}

export function dropPosition(bots, target) {
  return Math.min(target, bots.filter(b => !isAutomationBot(b)).length);
}
