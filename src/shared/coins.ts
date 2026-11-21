/** Coins in words, for agents and the owner alike: "1 coin", "15 coins". */
export const coinsText = (n: number): string => `${n} ${n === 1 ? 'coin' : 'coins'}`;
