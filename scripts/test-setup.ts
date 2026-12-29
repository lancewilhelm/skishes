// Loaded into each test process by `test.ts`.
import { setHostTempParent } from "../apps/server/src/host-temp.ts";

setHostTempParent(process.env.SKISHES_TEST_HOST_TEMP!);
