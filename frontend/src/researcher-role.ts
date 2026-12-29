import { createContext, useContext } from "react";

export const ResearcherOwner = createContext(false);
export const ResearcherManagementAccess = createContext(false);
export const useResearcherOwner = () => useContext(ResearcherOwner);

// Separate receipts by researcher and credential generation. The legacy owner
// keeps the pre-upgrade key so existing downloads can be resumed.
export const ResearcherExportScope = createContext("");
