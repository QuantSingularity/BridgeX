import axios from "axios";

const BASE = import.meta.env.VITE_API_URL || "http://localhost:4000";
const KEY_NAME = "bridgex_admin_key";

export const UNAUTHORIZED_EVENT = "bridgex:unauthorized";

/** Held for the browser tab only, never baked into the build. */
export const adminKey = {
  get: () => sessionStorage.getItem(KEY_NAME),
  set: (value) => sessionStorage.setItem(KEY_NAME, value),
  clear: () => sessionStorage.removeItem(KEY_NAME),
};

const api = axios.create({ baseURL: BASE, timeout: 15000 });

api.interceptors.request.use((request) => {
  const key = adminKey.get();
  if (key) request.headers["X-Admin-Key"] = key;
  return request;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      adminKey.clear();
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    }
    return Promise.reject(error);
  },
);

export const admin = {
  stats: () => api.get("/v1/admin/stats"),
  apps: () => api.get("/v1/admin/apps"),
  createApp: (data) => api.post("/v1/admin/apps", data),
  tokens: () => api.get("/v1/admin/tokens"),
  webhooks: (limit = 100) => api.get(`/v1/admin/webhooks?limit=${limit}`),
  audit: (limit = 100) => api.get(`/v1/admin/audit?limit=${limit}`),
};

export const institutions = {
  list: () => api.get("/v1/institutions"),
  get: (id) => api.get(`/v1/institutions/${id}`),
};

export default api;
