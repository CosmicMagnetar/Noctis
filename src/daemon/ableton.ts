import { createSocket } from 'node:dgram';

const loopback = '127.0.0.1';
const fields = new Map([
  ['/live/song/get/tempo', 'tempoBpm'],
  ['/live/song/get/signature_numerator', 'signatureNumerator'],
  ['/live/song/get/signature_denominator', 'signatureDenominator'],
  ['/live/song/get/is_playing', 'playing'],
]);

function oscString(value: string): Buffer {
  const length = Buffer.byteLength(value) + 1;
  const result = Buffer.alloc(Math.ceil(length / 4) * 4);
  result.write(value);
  return result;
}

function decodeScalar(packet: Buffer, address: string): number | boolean | undefined {
  const prefix = oscString(address);
  if (packet.length < prefix.length + 4 || !packet.subarray(0, prefix.length).equals(prefix)) return;
  const tag = packet.toString('ascii', prefix.length, prefix.length + 2);
  if (tag === ',T' || tag === ',F') return tag === ',T';
  if (packet.length !== prefix.length + 8) return;
  if (tag === ',i') return packet.readInt32BE(prefix.length + 4);
  if (tag === ',f') return packet.readFloatBE(prefix.length + 4);
}

let pending: Promise<Record<string, number | boolean>> | undefined;

/** AbletonOSC replies on a fixed port, so concurrent reads share its one loopback socket. */
export function inspectAbleton(ports = { send: 11000, reply: 11001 }): Promise<Record<string, number | boolean>> {
  if (pending) return pending;
  pending = new Promise<Record<string, number | boolean>>((resolve, reject) => {
    const socket = createSocket('udp4');
    const values: Record<string, number | boolean> = {};
    const finish = (error?: Error) => {
      clearTimeout(timeout);
      socket.removeAllListeners('message');
      socket.close(() => error ? reject(error) : resolve(values));
    };
    const timeout = setTimeout(() => finish(new Error('No complete AbletonOSC reply. Open Ableton Live and check the AbletonOSC control surface.')), 900);
    socket.once('error', () => finish(new Error('Could not open the local AbletonOSC reply port.')));
    socket.on('message', (packet, peer) => {
      if (peer.address !== loopback) return;
      for (const [address, field] of fields) {
        const value = decodeScalar(packet, address);
        if (value === undefined || (typeof value === 'number' && !Number.isFinite(value))) continue;
        if (field === 'playing') {
          if (typeof value !== 'boolean' && value !== 0 && value !== 1) continue;
          values[field] = Boolean(value);
        } else if (typeof value === 'number' && value > 0) {
          values[field] = value;
        }
      }
      if (Object.keys(values).length === fields.size) finish();
    });
    socket.bind(ports.reply, loopback, () => {
      for (const address of fields.keys()) socket.send(Buffer.concat([oscString(address), oscString(',')]), ports.send, loopback);
    });
  }).finally(() => { pending = undefined; });
  return pending;
}
