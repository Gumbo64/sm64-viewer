import { createContext, useContext } from 'react';

export const RomContext = createContext({ stored: [], add: async () => null });

/** `{ stored: ['us', 'jp'…], add(file) → version }`: the ROMs kept in this browser (RomGate). */
export const useRoms = () => useContext(RomContext);
