import { createContext, useContext } from 'react';

/** False in hosts that must not attach selection comments (version-history
 * snapshots, presentation deck, translation preview). Default true. */
export const CommentsEnabledContext = createContext(true);

export const useCommentsEnabled = (): boolean => useContext(CommentsEnabledContext);
