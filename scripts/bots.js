// Add computer managers to a room in its lobby, for testing or a practice game.
//   npm run bots -- <ROOMCODE> [count=3] [serverUrl=http://localhost:3000] [--fast]
// Bots ready up, then bid with human-ish delays until every XI is complete.
import { io } from 'socket.io-client';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const fast = process.argv.includes('--fast');
const [codeArg, countArg = '3', base = 'http://localhost:3000'] = args;
if (!codeArg) {
  console.error('Usage: npm run bots -- ROOMCODE [count] [serverUrl] [--fast]');
  process.exit(1);
}
const code = codeArg.toUpperCase();
const count = Math.min(9, Math.max(1, Number(countArg) || 3));
const NAMES = ['Robo Rob', 'Auto Ali', 'Bot Bev', 'Chip Charlie', 'Data Dee', 'Echo Ed', 'Fizz Fran', 'Gizmo Gus', 'Hal Harriet'];
const delay = (min, max) => new Promise((r) => setTimeout(r, fast ? 5 : min + Math.random() * (max - min)));

async function bot(i) {
  const name = NAMES[i];
  const res = await fetch(`${base}/api/rooms/${code}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, team: `${name.split(' ')[1]} United` }),
  });
  const seat = await res.json();
  if (!seat.ok) throw new Error(`${name}: ${seat.error}`);
  const s = io(base, { auth: { code, token: seat.token }, transports: ['websocket'] });
  let room = null;
  let you = null;
  let busy = false;
  const style = Math.random(); // how keen this bot is
  s.on('connect', () => s.emit('ready', { ready: true }, () => {}));
  s.on('room', (r) => (room = r));
  s.on('lot', (d) => room && (room.lot = d.lot));
  let dirty = false;
  const act = () => {
    const now = room?.lot;
    if (!now || now.phase !== 'bidding' || !you || you.lotNo !== now.no) return;
    if (you.canBid) {
      const valueGuess = Math.max(1, Math.round((you.balance / Math.max(1, you.emptySlots)) * (0.6 + style)));
      const next = now.price + 1;
      if (next <= Math.min(valueGuess, you.maxBid) && Math.random() < 0.85) {
        s.emit('bid', { lotNo: now.no, amount: next, opId: `${seat.managerId}:${now.no}:${next}` }, () => {});
        return;
      }
    }
    if (you.canPass) s.emit('pass', { lotNo: now.no, opId: `${seat.managerId}:${now.no}:pass` }, () => {});
  };
  // Think after a short delay; if new state arrives meanwhile, think again with the latest.
  const think = async () => {
    if (busy) {
      dirty = true;
      return;
    }
    busy = true;
    do {
      dirty = false;
      await delay(600, 3500);
      act();
    } while (dirty);
    busy = false;
  };
  s.on('you', (y) => {
    you = y;
    if (room?.status === 'finished') {
      console.log(`${name}: final whistle`);
      s.close();
      return;
    }
    if (y.canBid || y.canPass) think();
  });
  s.on('connect_error', (e) => console.error(`${name}: ${e.message}`));
  console.log(`${name} joined ${code}`);
}

for (let i = 0; i < count; i++) await bot(i).catch((e) => console.error(e.message));
