import { Institution, InstitutionId } from "../models/types";

export const INSTITUTIONS: Record<InstitutionId, Institution> = {
  chase: {
    id: "chase",
    name: "Chase Bank",
    country: "US",
    logo: null,
    primaryColor: "#117ACA",
    oauthSupported: true,
  },
  wells_fargo: {
    id: "wells_fargo",
    name: "Wells Fargo",
    country: "US",
    logo: null,
    primaryColor: "#CC0000",
    oauthSupported: true,
  },
  bank_of_america: {
    id: "bank_of_america",
    name: "Bank of America",
    country: "US",
    logo: null,
    primaryColor: "#E31837",
    oauthSupported: true,
  },
  barclays: {
    id: "barclays",
    name: "Barclays",
    country: "GB",
    logo: null,
    primaryColor: "#00AEEF",
    oauthSupported: true,
  },
  revolut: {
    id: "revolut",
    name: "Revolut",
    country: "GB",
    logo: null,
    primaryColor: "#191C1F",
    oauthSupported: true,
  },
};

export function getInstitution(id: InstitutionId): Institution | null {
  return INSTITUTIONS[id] ?? null;
}

export function listInstitutions(): Institution[] {
  return Object.values(INSTITUTIONS);
}
