import constants from "../common/constants.js";
import { cacheForget } from "../common/pageCache.js";
import { jwtDecode } from "jwt-decode";

class ApiServices {
  header() {
    return {
      "Content-Type": "application/json",
    };
  }
  checkLogin() {
    if (localStorage.getItem("currentUser")) {
      return fetch(`${constants.ROOT_URL}/`, {
        method: "HEAD",
      }).then(handleError);
    }
  }
  login(loginData) {
    return fetch(`${constants.ROOT_URL}/login`, {
      method: "POST",
      headers: this.header(),
      body: JSON.stringify(loginData),
    })
      .then((r) => {
        if (!r.ok) {
          throw new Error(r.statusText);
        }
        return r.text();
      })
      .then((text) => {
        let user = jwtDecode(text);
        localStorage.setItem("currentUser", JSON.stringify(user));
        localStorage.setItem("authToken", text);
        return user;
      });
  }
  logout() {
    removeUser();
    cacheForget();  // the pages kept in this browser
    fetch(`${constants.ROOT_URL}/logout`);
  }

  upload(parent, files) {
    const formData = new FormData();
    formData.append("parent", parent);
    files.forEach((f) => {
      // file extensions which are not lowecase break the upload

      // set the file extension to be lower case
      let sub = f.name.split(".")
      const ext = sub[sub.length - 1].toLowerCase()
      sub.pop()
      sub.push(ext)

      // copy file data to new (lowecase) file
      const newFile = new File([f], sub.join("."), {type: f.type});
      formData.append("file", newFile);
    });

    return fetch(`${constants.ROOT_URL}/documents/upload`, {
      method: "POST",
      body: formData,
    }).then(async (r) => {
      if (r.status === 409) {
        const body = await r.json();
        const err = new Error(body.error);
        err.status = 409;
        err.docId = body.docId;
        throw err;
      }
      if (!r.ok) {
        const body = await r.json();
        throw new Error(body.error || r.statusText);
      }
      return r.json();
    });
  }

  listPasscodeResets() {
    return fetch(`${constants.ROOT_URL}/passcode/resets`, {
      method: "GET",
      headers: this.header(),
    }).then((r) => {
      if (!r.ok) {
        handleError(r);
        return Promise.reject(r.status);
      }
      return r.json();
    });
  }
  approvePasscodeReset(uuid) {
    return fetch(`${constants.ROOT_URL}/passcode/resets/${uuid}/approve`, {
      method: "POST",
      headers: this.header(),
    }).then((r) => handleError(r));
  }
  dismissPasscodeReset(uuid) {
    return fetch(`${constants.ROOT_URL}/passcode/resets/${uuid}`, {
      method: "DELETE",
      headers: this.header(),
    }).then((r) => handleError(r));
  }

  resetPassword(resetPasswordForm) {
    return fetch(`${constants.ROOT_URL}/profile`, {
      method: "POST",
      headers: this.header(),
      body: JSON.stringify({
        ...resetPasswordForm,
      }),
    });
  }

  // may this document be written on in the viewer (rm-pages decides): {editable, hint}
  editAccess(id) {
    return fetch(`${constants.ROOT_URL}/edit/docs/${id}`, {
      method: "GET",
      headers: this.header(),
      cache: "no-store",
    }).then((r) => (r.ok ? r.json() : Promise.reject(r.status)));
  }

  // a page's strokes (rm-pages' page view), for the page cache
  pageInk(id, n) {
    return fetch(`${constants.ROOT_URL}/edit/docs/${encodeURIComponent(id)}/pages/${n}`, { method: "GET", cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)));
  }

  listDocument() {
    return fetch(`${constants.ROOT_URL}/documents`, {
      method: "GET",
      headers: this.header(),
    }).then((r) => {
      if (!r.ok) {
        handleError(r);
        return Promise.reject(r.status);
      }
      return r.json();
    });
  }
  getCode() {
    return fetch(`${constants.ROOT_URL}/newcode`, {
      method: "GET",
      headers: this.header(),
    }).then((r) => {
      if (!r.ok) {
        handleError(r);
        return Promise.reject(r.status);
      }
      return r.json();
    });
  }

  // a documents call with a JSON body; rejects with the server's own words
  documentsCall(method, path, body) {
    return fetch(`${constants.ROOT_URL}/documents${path}`, {
      method,
      headers: this.header(),
      body: JSON.stringify(body),
    }).then(async (r) => {
      if (r.ok) return r.json().catch(() => null);
      if (r.status === 401) handleError(r);
      const d = await r.json().catch(() => null);
      throw new Error((d && d.error) || r.statusText || `HTTP ${r.status}`);
    });
  }
  // saved filters of the file list: [{id, name, folderId, status, tags}], folderId "" = My Files
  filtersCall(method, path, body) {
    return fetch(`${constants.ROOT_URL}/filters${path}`, { method, headers: this.header(), body: body && JSON.stringify(body) }).then(async (r) => {
      if (r.ok) return r.json().catch(() => null);
      if (r.status === 401) handleError(r);
      const d = await r.json().catch(() => null);
      throw new Error((d && d.error) || r.statusText || `HTTP ${r.status}`);
    });
  }
  getFilters() { return this.filtersCall("GET", "").then((r) => r?.filters || []); }
  saveFilter(filter) { return this.filtersCall("POST", "", filter); }
  deleteFilter(id) { return this.filtersCall("DELETE", `/${id}`); }

  // move documents and folders, all or none: parentId "" = My Files, "trash" = Trash
  moveDocuments(ids, parentId) {
    return this.documentsCall("POST", "/move", { ids, parentId });
  }
  // delete items of the Trash for good
  purgeDocuments(ids) {
    return this.documentsCall("POST", "/purge", { ids });
  }
  // document tags of several documents, after adding and removing: {docs: {id: [tags]}, failed: {id: why}}
  tagDocuments(ids, { add = [], remove = [] } = {}) {
    return this.documentsCall("POST", "/tags", { ids, add, remove });
  }
  // rename in place: the server sets name and parent together, so the parent goes along
  renameDocument(id, name, parentId) {
    return this.documentsCall("PUT", "", { documentId: id, name, parentId });
  }

  download(id, exportType) {
    let url = `${constants.ROOT_URL}/documents/${id}`;
    if (exportType) url += `?type=${exportType}`;
    return fetch(url, {
      method: "GET",
    }).then((r) => {
      handleError(r);
      return r.blob();
    });
  }
  // the document's tags and its pages' tags, pages in display order
  documentTags(id) {
    return fetch(`${constants.ROOT_URL}/documents/${encodeURIComponent(id)}/tags`, {
      method: "GET",
    }).then((r) => {
      if (!r.ok) {
        handleError(r);
        return Promise.reject(r.status);
      }
      return r.json();
    });
  }

  // where to reopen a document: {page, source: web|tablet|none, at}
  getViewPosition(id) {
    return fetch(`${constants.ROOT_URL}/documents/${encodeURIComponent(id)}/position`, {
      method: "GET",
    }).then((r) => (r.ok ? r.json() : Promise.reject(r.status)));
  }
  // remember the page the viewer shows (1-based); keepalive: still sent while
  // the tab closes
  putViewPosition(id, page, pages, keepalive = false) {
    return fetch(`${constants.ROOT_URL}/documents/${encodeURIComponent(id)}/position`, {
      method: "PUT",
      keepalive,
      headers: this.header(),
      body: JSON.stringify({ page, pages }),
    }).then((r) => (r.ok ? null : Promise.reject(r.status)));
  }

  // add and remove tags by hand: the document's (no pageId) or one page's; answers like documentTags
  editDocumentTags(id, { pageId, add = [], remove = [] }) {
    return fetch(`${constants.ROOT_URL}/documents/${encodeURIComponent(id)}/tags`, {
      method: "POST",
      headers: this.header(),
      body: JSON.stringify({ page_id: pageId || "", add, remove }),
    }).then((r) => {
      if (!r.ok) {
        return r.json().catch(() => ({})).then((d) => { throw new Error(d.error || r.statusText); });
      }
      return r.json();
    });
  }

  createFolder(data) {
    return fetch(`${constants.ROOT_URL}/folders`, {
      method: "POST",
      headers: this.header(),
      body: JSON.stringify(data),
    }).then((r) => {
      if (!r.ok) {
        handleError(r);
        return Promise.reject(r.status);
      }
      return r.json();
    });
  }
  updateuser(usr) {
    return fetch(`${constants.ROOT_URL}/users`, {
      method: "PUT",
      headers: this.header(),
      body: JSON.stringify(usr),
    }).then((r) => handleError(r));
  }
  createuser(usr) {
    return fetch(`${constants.ROOT_URL}/users`, {
      method: "POST",
      headers: this.header(),
      body: JSON.stringify(usr),
    }).then((r) => handleError(r));
  }
  deleteuser(userid) {
    return fetch(`${constants.ROOT_URL}/users/${userid}`, {
      method: "DELETE",
      headers: this.header(),
    }).then((r) => handleError(r));
  }

  listintegration() {
    return fetch(`${constants.ROOT_URL}/integrations`, {
      method: "GET",
      headers: this.header(),
    }).then((r) => {
      if (!r.ok) {
        handleError(r);
        return Promise.reject(r.status);
      }
      return r.json();
    });
  }
  updateintegration(integration) {
    return fetch(`${constants.ROOT_URL}/integrations/${integration.id}`, {
      method: "PUT",
      headers: this.header(),
      body: JSON.stringify(integration),
    }).then((r) => handleError(r));
  }
  createintegration(integration) {
    return fetch(`${constants.ROOT_URL}/integrations`, {
      method: "POST",
      headers: this.header(),
      body: JSON.stringify(integration),
    }).then((r) => handleError(r));
  }
  deleteintegration(integrationid) {
    return fetch(`${constants.ROOT_URL}/integrations/${integrationid}`, {
      method: "DELETE",
      headers: this.header(),
    }).then((r) => handleError(r));
  }

  // automation (R-B6): every rules call is under /ui/api/automation
  automation(method, path, body) {
    return fetch(`${constants.ROOT_URL}/automation${path}`, {
      method,
      headers: this.header(),
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(async (r) => {
      if (r.status === 401) {
        removeUser();
        window.location.reload(true);
        // reject, never resolve undefined: the Automation page's 30 s poller
        // did getAutomationLog().then(setLog), so an expired session set log
        // to undefined and the render crashed on log.moves (GlitchTip #185)
        const err = new Error("Session expired");
        err.status = 401;
        throw err;
      }
      let data = null;
      try {
        data = await r.json();
      } catch (e) {
        data = null;
      }
      if (!r.ok) {
        const err = new Error((data && data.error) || r.statusText);
        err.status = r.status;
        err.body = data;
        throw err;
      }
      return data;
    });
  }
  getAutomation() {
    return this.automation("GET", "");
  }
  saveAutomation(config) {
    return this.automation("PUT", "", config);
  }
  getAutomationState() {
    return this.automation("GET", "/state");
  }
  previewAutomation(request) {
    return this.automation("POST", "/preview", request || {});
  }
  runAutomationNow() {
    return this.automation("POST", "/run-now");
  }
  getAutomationLog() {
    return this.automation("GET", "/log");
  }
  undoAutomationMove(entryId) {
    return this.automation("POST", `/undo/${encodeURIComponent(entryId)}`);
  }
  reapplyAutomationHold(holdId) {
    return this.automation("POST", `/reapply/${encodeURIComponent(holdId)}`);
  }
  getWatchables() {
    return this.automation("GET", "/watchables");
  }
  getPageTags() {
    return this.automation("GET", "/page-tags");
  }
  // the page watch status, last runs and the page action defaults
  getPipeline() {
    return this.automation("GET", "/pipeline");
  }
  runPipelineNow() {
    return this.automation("POST", "/pipeline/run-now");
  }
}

function removeUser(){
  localStorage.removeItem("currentUser");
  localStorage.removeItem("authToken");
}
function handleError(r) {
  if (!r.ok) {
    if (r.status === 401) {
      removeUser();
      window.location.reload(true);
      return
    }
    if (r.headers.get("Content-Type").startsWith("application/json")) {
      return r.json().then(d => {throw new Error(d.error)});
    }
    if (r.status === 400) {
      return r.text().then(text => {throw new Error(text)})
    }
    return Promise.reject(r.status)
  }
}

const apiServices = new ApiServices()
export default apiServices
