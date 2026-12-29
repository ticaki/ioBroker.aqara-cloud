// This file extends the AdapterConfig type from "@types/iobroker"
import type { native } from '../../io-package.json';

type Native = typeof native;

// Augment the globally declared type ioBroker.AdapterConfig
declare global {
    namespace ioBroker {
        interface AdapterConfig extends Native {}
    }
}

// this is required so the above AdapterConfig is found by TypeScript / type checking
export {};
