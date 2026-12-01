import { useEffect, useState } from "react";
import useDatabaseStore from "./useDatabaseStore";
import { useMemoizedFn } from "ahooks";
import type { RowData } from "../types";

/**
 * 视图内的行详情开合状态。宿主传了 onRowDetailOpen 时由宿主接管打开（如卡片库），
 * showRowDetail 只打开内置详情（新建行后直接进入编辑用）。
 */
function useRowDetail(onRowDetailOpen?: (row: RowData) => void) {
  const [detailRowId, setDetailRowId] = useState<string | null>(null);

  const openRowDetail = useMemoizedFn((row: RowData) => {
    if (onRowDetailOpen) onRowDetailOpen(row);
    else setDetailRowId(row.id);
  });

  const showRowDetail = useMemoizedFn((rowId: string) => {
    if (!onRowDetailOpen) setDetailRowId(rowId);
  });

  const closeRowDetail = useMemoizedFn(() => setDetailRowId(null));

  // 宿主经 DatabaseRef.openRowDetail 请求打开的行，交给当前视图的打开逻辑
  const detailRequest = useDatabaseStore(state => state.detailRequest);
  const rows = useDatabaseStore(state => state.rows);
  const clearRequest = useDatabaseStore(state => state.clearRowDetailRequest);
  useEffect(() => {
    if (!detailRequest) return;
    const row = rows.find(item => item.id === detailRequest.rowId);
    clearRequest();
    if (row) openRowDetail(row);
    // 只响应新请求；行数据变化不重复打开
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailRequest]);

  return { detailRowId, openRowDetail, showRowDetail, closeRowDetail };
}

export default useRowDetail;
