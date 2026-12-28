import { useMemo, useState } from "react";
import { Stack } from "react-bootstrap";
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  getExpandedRowModel,
  flexRender,
} from "@tanstack/react-table";
import FileIcon from "./FileIcon";
import moment from "moment";
import { MOVE_TYPE, dragIds, movedIds } from "./move";
import { itemsText } from "./fileOps";
import DocFacts from "./DocFacts";
import { BsChevronDown, BsChevronRight, BsCollection } from "react-icons/bs";
import { foldSeries } from "./series";
import { readingState } from "./fileOps";

// optional: load user-specific locale from config
// moment.locale(locale); // eg. 'de' or 'fr'

function formatBytes(bytes) {
  if(bytes === 0) return '0 Bytes';
  let k = 1024,
    sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'],
    i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

// seriesText "12 files, 9 unread"
const seriesText = (nodes) => {
  const unread = nodes.filter((n) => readingState(n.data) === "unread").length;
  return `${nodes.length} files${unread ? `, ${unread} unread` : ""}`;
};

export default function FileListViewer({ listStyle, files, onSelect, selectedIds = [], onSelectItem, onSelectSeries, folderId, openSeries, onOpenSeries, allSelected, onSelectAll, onMove, canDrop, noteOf }) {
  // drag and drop: any row drags (with the selection when it is part of it); folders take drops
  const [dropId, setDropId] = useState(null);
  const dragProps = (node) => {
    if (!onMove) return {};
    const props = {
      draggable: true,
      onDragStart: (e) => {
        const ids = node.series ? node.children.map((c) => c.id) : [node.id];
        e.dataTransfer.setData(MOVE_TYPE, JSON.stringify(dragIds(ids, selectedIds)));
        e.dataTransfer.effectAllowed = "move";
      },
    };
    if (!node.data?.isFolder) return props;
    return {
      ...props,
      onDragOver: (e) => {
        if (!Array.from(e.dataTransfer.types || []).includes(MOVE_TYPE)) return;
        e.preventDefault();
        e.stopPropagation(); // not the upload drop zone
        e.dataTransfer.dropEffect = "move";
        setDropId(node.id);
      },
      onDragLeave: () => setDropId((id) => (id === node.id ? null : id)),
      onDrop: (e) => {
        setDropId(null);
        const ids = movedIds(e);
        if (!ids) return;
        e.preventDefault();
        e.stopPropagation();
        if (canDrop(node, ids)) onMove(ids, node);
      },
    };
  };
  const dropClass = (node) => (dropId === node.id ? " drop-target" : "");

  const onClickItem = (file) => {
    onSelect(file);
  }

  const isFolderClassName = (item) => {
    if (item.isFolder) return "is-folder";
    return "";
  }

  // Define columns for TanStack Table
  const columns = useMemo(
    () => [
      {
        id: 'select',
        header: () => (
          // the label is the tap target: the box alone is too small for a finger
          <label className="filelist-tick">
            <input
              type="checkbox"
              aria-label="Select all"
              checked={!!allSelected}
              ref={(el) => { if (el) el.indeterminate = selectedIds.length > 0 && !allSelected; }}
              onChange={onSelectAll}
              className="filelist-checkbox"
            />
          </label>
        ),
        cell: ({ row: { original: node } }) => {
          const ids = node.series ? node.children.map((c) => c.id) : [node.id];
          const ticked = ids.filter((id) => selectedIds.includes(id)).length;
          return (
            <label className="filelist-tick" onClick={(e) => e.stopPropagation()}>
              <input
                type="checkbox"
                aria-label={node.series ? `Select all ${ids.length} of ${node.data.name}` : `Select ${node.data.name}`}
                checked={ticked === ids.length}
                ref={(el) => { if (el) el.indeterminate = ticked > 0 && ticked < ids.length; }}
                onChange={() => (node.series ? onSelectSeries(ids) : onSelectItem && onSelectItem(node.id))}
                className="filelist-checkbox"
              />
            </label>
          );
        },
        enableSorting: false,
        size: 40,
      },
      {
        id: 'icon',
        header: '',
        cell: ({ row }) => (row.original.series ? <BsCollection aria-hidden="true" /> : <FileIcon file={row.original.data} />),
        enableSorting: false,
        size: 40,
      },
      {
        accessorKey: 'data.name',
        id: 'name',
        header: 'Name',
        cell: ({ row }) => row.original.series ? (
          <button type="button" className="filelist-series" aria-expanded={row.getIsExpanded()}>
            <span className="filelist-name">{row.original.data.name}</span>
            {row.getIsExpanded() ? <BsChevronDown aria-hidden="true" /> : <BsChevronRight aria-hidden="true" />}
            <small>{seriesText(row.original.children)}</small>
          </button>
        ) : (
          <div className={isFolderClassName(row.original)}>
            <span className="filelist-name">{row.original.data.name}</span>
            {noteOf && noteOf(row.original.data) && <small className="filelist-note">{noteOf(row.original.data)}</small>}
            <DocFacts item={row.original.data} />
          </div>
        ),
        sortingFn: (rowA, rowB) => {
          return rowA.original.data.name.localeCompare(rowB.original.data.name);
        },
      },
      {
        id: 'metadata',
        header: 'Size',
        accessorFn: (row) => row.isLeaf || row.series ? row.data.size : row.children?.length || 0,
        cell: ({ row }) => (
          <div className="filelist-metadata">
            {!row.original.isLeaf && !row.original.series && <span>{row.original.children?.length ? itemsText(row.original.children.length) : "empty"}</span>}
            {(row.original.isLeaf || row.original.series) && <span>{formatBytes(row.original.data.size)}</span>}
          </div>
        ),
        sortingFn: (rowA, rowB) => {
          const valA = rowA.original.isLeaf || rowA.original.series ? rowA.original.data.size : rowA.original.children?.length || 0;
          const valB = rowB.original.isLeaf || rowB.original.series ? rowB.original.data.size : rowB.original.children?.length || 0;
          return valA - valB;
        },
      },
      {
        accessorKey: 'data.lastModified',
        id: 'lastModified',
        header: 'Last Modified',
        cell: ({ row }) => (
          <div className="filelist-metadata">
            {moment(row.original.data.lastModified).format('L')}{" "}
            {moment(row.original.data.lastModified).format('LT')}
          </div>
        ),
        sortingFn: (rowA, rowB) => {
          const dateA = new Date(rowA.original.data.lastModified);
          const dateB = new Date(rowB.original.data.lastModified);
          return dateA.getTime() - dateB.getTime();
        },
        sortDescFirst: true, // Default to newest first for this column
      },
    ],
    [selectedIds, onSelectItem, onSelectSeries, allSelected, onSelectAll, noteOf]
  );

  const rows = useMemo(() => foldSeries(files || [], folderId), [files, folderId]);
  const table = useReactTable({
    data: rows,
    columns,
    getRowId: (node) => node.id,
    getSubRows: (node) => (node.series ? node.children : undefined),
    getExpandedRowModel: getExpandedRowModel(),
    state: { expanded: openSeries },
    onExpandedChange: onOpenSeries,
    autoResetExpanded: false,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    enableSortingRemoval: false, // Always have a sort direction
    initialState: {
      sorting: [
        {
          id: 'lastModified',
          desc: true, // Default: newest first
        },
      ],
    },
  });

  const gridFolderItems = files.filter(file => !file.isLeaf).map(file =>
    <div className={"filegrid-folder-item" + dropClass(file)} key={file.id} {...dragProps(file)}>
      <input
        type="checkbox"
        aria-label={`Select ${file.data.name}`}
        checked={selectedIds.includes(file.id)}
        onClick={e => e.stopPropagation()}
        onChange={() => onSelectItem && onSelectItem(file.id)}
        className="filelist-checkbox"
      />
      <div className="filegrid-checkbox-spacer" onClick={() => onClickItem(file)}>
        <FileIcon file={file.data} />
        {file.data.name}
      </div>
    </div>
  );

  const gridFileItems = files.filter(file => file.isLeaf).map(file =>
    <div className="filegrid-file-item" key={file.id} {...dragProps(file)}>
      <input
        type="checkbox"
        aria-label={`Select ${file.data.name}`}
        checked={selectedIds.includes(file.id)}
        onClick={e => e.stopPropagation()}
        onChange={() => onSelectItem && onSelectItem(file.id)}
        className="filelist-checkbox"
      />
      <div className="filegrid-checkbox-spacer fileicon" onClick={() => onClickItem(file)}>
        <FileIcon file={file.data} />
      </div>
      <div className="filename">
        {file.data.name}
      </div>
      <div className="filegrid-metadata">
        <span>{formatBytes(file.data.size)}</span>
        <DocFacts item={file.data} />
      </div>
    </div>
  );

  return (
    <>
      {files && (listStyle === "list") && (
        <div>
          <div style={{ height: '1em', width: '100%' }}></div>
          <div className="filelist">
            {/* Table header */}
            {table.getHeaderGroups().map(headerGroup => (
              <div key={headerGroup.id} className="filelist-header">
                {headerGroup.headers.map(header => (
                  <div
                    key={header.id}
                    className={`filelist-header-cell filelist-col-${header.column.id} ${header.column.getCanSort() ? 'sortable' : ''}`}
                    style={{
                      width: header.getSize() !== 150 ? `${header.getSize()}px` : 'auto',
                      flex: header.getSize() === 150 ? 1 : undefined,
                      cursor: header.column.getCanSort() ? 'pointer' : 'default',
                    }}
                    onClick={header.column.getToggleSortingHandler()}
                  >
                    {header.isPlaceholder
                      ? null
                      : flexRender(
                          header.column.columnDef.header,
                          header.getContext()
                        )}
                    {header.column.getCanSort() && (
                      <span className="sort-indicator">
                        {header.column.getIsSorted() === 'asc' ? ' ↑' : header.column.getIsSorted() === 'desc' ? ' ↓' : ' ⇅'}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            ))}

            {/* Table body */}
            <Stack gap={1}>
              {table.getRowModel().rows.map(row => (
                <div
                  key={row.id}
                  className={"filelist-item p-2" + (row.depth ? " in-series" : "") + (selectedIds.includes(row.original.id) ? " ticked" : "") + dropClass(row.original)}
                  onClick={() => (row.original.series ? row.toggleExpanded() : onClickItem(row.original))}
                  {...dragProps(row.original)}
                >
                  <Stack direction="horizontal">
                    {row.getVisibleCells().map(cell => (
                      <div
                        key={cell.id}
                        className={`filelist-col-${cell.column.id}`}
                        style={{
                          width: cell.column.getSize() !== 150 ? `${cell.column.getSize()}px` : 'auto',
                          flex: cell.column.getSize() === 150 ? 1 : undefined,
                        }}
                      >
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </div>
                    ))}
                  </Stack>
                </div>
              ))}
            </Stack>
          </div>
        </div>
      )}

      {files && (listStyle === "grid") && (
        <div>
          <div style={{ height: '1em', width: '100%' }}></div>
          <div className="filegrid">
            {gridFolderItems}
          </div>
          <div style={{ height: '1em', width: '100%' }}></div>
          <div className="filegrid">
            {gridFileItems}
          </div>
        </div>
      )}
    </>
  );
}
