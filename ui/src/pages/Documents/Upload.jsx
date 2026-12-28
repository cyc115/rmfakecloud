import { useState } from "react";
import { useDropzone } from "react-dropzone";
import Button from "react-bootstrap/Button";
import Spinner from "react-bootstrap/Spinner";
import { toast } from "react-toastify";
import apiservice from "../../services/api.service";
import { MOVE_TYPE } from "./move";

async function uploadFilesInBatches(files, uploadFolder, batchSize = 100) {
  const totalFiles = files.length;
  let uploadedCount = 0;

  while (uploadedCount < totalFiles) {
    const batch = files.slice(uploadedCount, uploadedCount + batchSize);
    try {
      await apiservice.upload(uploadFolder, batch);
      uploadedCount += batchSize;
    } catch (e) {
      if (e.status === 409 && e.docId) {
        if (window.confirm(`${e.message}\n\nOverwrite?`)) {
          // the new file brings the same id: the old one has to be gone, not in the Trash
          await apiservice.moveDocuments([e.docId], "trash");
          await apiservice.purgeDocuments([e.docId]);
          await apiservice.upload(uploadFolder, batch);
          uploadedCount += batchSize;
          continue;
        }
        return;
      }
      console.error("Batch upload error:", e);
      throw e;
    }
  }
}

// useUpload uploads into a folder: files dropped anywhere on the pane that gets
// getRootProps, or picked with the button (open). disabled: the Trash
export default function useUpload({ filesUploaded, uploadFolder, disabled }) {
  const [uploading, setUploading] = useState(false);
  const onDropAccepted = async (files) => {
    try {
      setUploading(true);
      await uploadFilesInBatches(files, uploadFolder);
      filesUploaded();
    } catch (e) {
      toast.error("upload error" + e.toString());
    } finally {
      setUploading(false);
    }
  };
  const { getRootProps, getInputProps, open, isDragActive } = useDropzone({
    accept: {
      "application/pdf": [],
      "application/zip": [".zip", ".rmdoc"],
      "application/epub+zip": [],
    },
    onDropAccepted,
    onDropRejected: (files) => toast.error(`Not uploaded: ${files.map((f) => f.file.name).join(", ")}. Only PDF, EPUB, ZIP and RMDOC files up to 1 GB.`),
    maxSize: 1 * 1024 * 1024 * 1024, // 1GB
    noClick: true,
    noKeyboard: true,
    disabled: disabled || uploading,
  });
  // rows dragged to a folder are moves, not uploads
  const notMoves = (e) => { if (Array.from(e.dataTransfer?.types || []).includes(MOVE_TYPE)) e.stopPropagation(); };
  return {
    paneProps: getRootProps({ role: undefined, tabIndex: undefined, onDragEnter: notMoves, onDragOver: notMoves, onDrop: notMoves }),
    dragging: isDragActive,
    input: <input {...getInputProps()} aria-label="Upload files" />,
    button: (
      <Button size="sm" variant="outline-secondary" disabled={uploading} onClick={open}>
        {uploading ? <Spinner animation="border" size="sm" aria-label="Uploading" /> : "Upload"}
      </Button>
    ),
  };
}
