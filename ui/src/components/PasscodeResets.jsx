import { useEffect, useState } from "react";
import Button from "react-bootstrap/Button";
import Container from "react-bootstrap/Container";
import ListGroup from "react-bootstrap/ListGroup";

import apiservice from "../services/api.service";
import { useAuthState } from "../common/useAuthContext";

export default function PasscodeResets() {
  const { state: { user } } = useAuthState();
  const [resets, setResets] = useState([]);
  const [error, setError] = useState("");

  // a background poll every 5 s: a dropped connection (slow link home) only skips one round. It used to
  // leave "TypeError: Failed to fetch" above every page until reload (2026-12-27).
  const load = () => {
    apiservice
      .listPasscodeResets()
      .then((list) => { setResets(Array.isArray(list) ? list : []); setError(""); })
      .catch(() => {});
  };
  const failed = (what) => (e) =>
    setError(`Could not ${what} the passcode reset: ${e instanceof TypeError ? "the connection home dropped, try again" : e.message || e}`);

  useEffect(() => {
    if (!user) {
      setResets([]);
      return;
    }
    load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, [user]);

  const approve = (uuid) => {
    apiservice
      .approvePasscodeReset(uuid)
      .then(load)
      .catch(failed("approve"));
  };

  const dismiss = (uuid) => {
    apiservice
      .dismissPasscodeReset(uuid)
      .then(load)
      .catch(failed("dismiss"));
  };

  if (!user) {
    return null;
  }
  if (resets.length === 0 && !error) {
    return null;
  }

  return (
    <Container fluid className="pt-3">
      {error && <div className="alert alert-danger mb-2" data-testid="passcode-error">{error}</div>}
      <ListGroup className="mb-0">
        {resets.map((r) => (
          <ListGroup.Item
            key={r.RequestID}
            className="d-flex justify-content-between align-items-center"
          >
            <div>
              <div><strong>Passcode reset requested</strong> — {r.DeviceName || "device"}</div>
              <small className="text-muted">
                {r.DeviceID} &middot; {new Date(r.Created).toLocaleString()}
              </small>
            </div>
            <div className="d-flex gap-2">
              <Button variant="outline-secondary" onClick={() => dismiss(r.RequestID)}>
                Dismiss
              </Button>
              <Button variant="primary" onClick={() => approve(r.RequestID)}>
                Approve
              </Button>
            </div>
          </ListGroup.Item>
        ))}
      </ListGroup>
    </Container>
  );
}
