const { getAccessToken } = require("./gcp-auth");

const BASE = (projectId) =>
  `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;

// ---- Firestore <-> plain JS value conversion -------------------------------

function toFirestoreValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") {
    return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  }
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (Array.isArray(v)) {
    return { arrayValue: { values: v.map(toFirestoreValue) } };
  }
  if (typeof v === "object") {
    const fields = {};
    for (const k of Object.keys(v)) fields[k] = toFirestoreValue(v[k]);
    return { mapValue: { fields } };
  }
  throw new Error(`Cannot convert value to Firestore type: ${v}`);
}

function fromFirestoreValue(fv) {
  if (!fv) return null;
  if ("nullValue" in fv) return null;
  if ("stringValue" in fv) return fv.stringValue;
  if ("booleanValue" in fv) return fv.booleanValue;
  if ("integerValue" in fv) return parseInt(fv.integerValue, 10);
  if ("doubleValue" in fv) return fv.doubleValue;
  if ("timestampValue" in fv) return new Date(fv.timestampValue);
  if ("arrayValue" in fv) return (fv.arrayValue.values || []).map(fromFirestoreValue);
  if ("mapValue" in fv) return fromFirestoreDoc(fv.mapValue.fields || {});
  return null;
}

function fromFirestoreDoc(fields) {
  const out = {};
  for (const k of Object.keys(fields || {})) out[k] = fromFirestoreValue(fields[k]);
  return out;
}

function toFirestoreFields(obj) {
  const fields = {};
  for (const k of Object.keys(obj)) fields[k] = toFirestoreValue(obj[k]);
  return fields;
}

// ---- REST calls -------------------------------------------------------------

async function fsFetch(env, path, init = {}) {
  const token = await getAccessToken(env);
  const res = await fetch(`${BASE(env.GCP_PROJECT_ID)}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  if (!res.ok) {
    throw new Error(`Firestore ${init.method || "GET"} ${path} failed: ${res.status} ${await res.text()}`);
  }
  return res.status === 204 ? null : res.json();
}

async function getDoc(env, path) {
  try {
    const doc = await fsFetch(env, `/${path}`);
    return { id: path.split("/").pop(), path, data: fromFirestoreDoc(doc.fields) };
  } catch (e) {
    if (String(e.message).includes(" 404")) return null;
    throw e;
  }
}

async function setDoc(env, path, data, { merge = true } = {}) {
  const fieldPaths = merge ? Object.keys(data).map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`) : [];
  const qs = fieldPaths.length ? `?${fieldPaths.join("&")}` : "";
  return fsFetch(env, `/${path}${qs}`, {
    method: "PATCH",
    body: JSON.stringify({ fields: toFirestoreFields(data) }),
  });
}

async function addDoc(env, collectionPath, data) {
  const res = await fsFetch(env, `/${collectionPath}`, {
    method: "POST",
    body: JSON.stringify({ fields: toFirestoreFields(data) }),
  });
  const id = res.name.split("/").pop();
  return { id, path: `${collectionPath}/${id}` };
}

// Run a structured query. `from` is a collection id, `parent` is the doc path
// containing it (empty string for root/top-level collections).
async function runQuery(env, { parent = "", from, where = [], orderBy = null, limit = 50 }) {
  const structuredQuery = {
    from: [{ collectionId: from }],
    limit,
  };
  if (where.length === 1) {
    const [field, op, value] = where[0];
    structuredQuery.where = {
      fieldFilter: { field: { fieldPath: field }, op, value: toFirestoreValue(value) },
    };
  } else if (where.length > 1) {
    structuredQuery.where = {
      compositeFilter: {
        op: "AND",
        filters: where.map(([field, op, value]) => ({
          fieldFilter: { field: { fieldPath: field }, op, value: toFirestoreValue(value) },
        })),
      },
    };
  }
  if (orderBy) {
    structuredQuery.orderBy = [{ field: { fieldPath: orderBy.field }, direction: orderBy.dir || "ASCENDING" }];
  }

  const results = await fsFetch(env, `/${parent}:runQuery`, {
    method: "POST",
    body: JSON.stringify({ structuredQuery }),
  });

  return (results || [])
    .filter((r) => r.document)
    .map((r) => ({
      id: r.document.name.split("/").pop(),
      path: r.document.name.split("/documents/")[1],
      data: fromFirestoreDoc(r.document.fields),
    }));
}

module.exports = { getDoc, setDoc, addDoc, runQuery, toFirestoreValue, fromFirestoreValue };
