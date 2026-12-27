import { createContext } from 'react';

/** The tab strip hosts preview actions unless it is hidden in focus mode. */
export const PreviewActionsContext = createContext<HTMLElement | null>(null);
