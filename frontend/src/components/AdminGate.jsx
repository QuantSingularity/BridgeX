import React, { useEffect, useState } from "react";
import { admin, adminKey, UNAUTHORIZED_EVENT } from "../api";
import { Alert, Button, Card, Input } from "./UI";

/** Renders the dashboard only once a valid admin key has been entered. */
export default function AdminGate({ children }) {
  const [unlocked, setUnlocked] = useState(() => Boolean(adminKey.get()));
  const [value, setValue] = useState("");
  const [error, setError] = useState(null);

  useEffect(() => {
    const lock = () => setUnlocked(false);
    window.addEventListener(UNAUTHORIZED_EVENT, lock);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, lock);
  }, []);

  const submit = async (event) => {
    event.preventDefault();
    setError(null);
    adminKey.set(value.trim());
    try {
      await admin.stats();
      setValue("");
      setUnlocked(true);
    } catch (failure) {
      adminKey.clear();
      setError(failure.response?.data?.error || "Could not reach the API");
    }
  };

  if (unlocked) return children;

  return (
    <div style={{ maxWidth: "360px", margin: "15vh auto", padding: "0 16px" }}>
      <Card>
        <form onSubmit={submit}>
          {error && <Alert type="error" message={error} />}
          <Input
            label="Admin API key"
            type="password"
            autoComplete="off"
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
          <Button>Unlock dashboard</Button>
        </form>
      </Card>
    </div>
  );
}
