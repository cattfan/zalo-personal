# `@nextstudio/zalo-personal-sim`

In-memory Zalo Web server and phone for testing apps built on [`@nextstudio/zalo-personal`](../../packages/zalo-personal). It plugs in through `ZaloTransport`: no network sockets, no real account.

```ts
import { ZaloAccountClient } from '@nextstudio/zalo-personal';
import { ZaloWebSim } from '@nextstudio/zalo-personal-sim';

const sim = new ZaloWebSim();
const account = await ZaloAccountClient.create({ id: 'test', transportFactory: () => sim.transport });
await account.loginWithQr({ onQr: () => undefined });
```

The simulator answers in the shapes Zalo Web returned when they were last recorded. It does not prove that Zalo still behaves that way today.

Use it in tests only, never in production.

## License

[MIT](./LICENSE) © 2026 cattfan
