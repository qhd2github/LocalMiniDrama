# RCS 定制检讨：KIT 区域通道共用化——主数据变更与空车判定的重新审视（中文翻译）

> 原文件：`KITエリアのレーン共用化_マスタ変更と空車判定の見直し_v2 (1).pptx`（共 7 页）
> 副标题：通过主数据变更实现 next_target：DELIVERY（当前位置＝LOADING）的方案
> 日期/作者：2026年12月15日　外山
> 说明：日语原文由 PowerPoint 提取后翻译；备忘录（Notes）也一并翻译。术语保留原文对照。

---

## 第 1 页 · 封面

**RCS 定制检讨**
**KIT 区域的通道共用化**

next_target：通过主数据变更实现 DELIVERY（当前位置＝LOADING）的方案

2026年12月15日　外山

> 备注：对象是装载完成后（当前位置＝LOADING）的 DELIVERY 选择 KIT 为目的地的场景。BUFFER、LINE 不在本次范围内。

---

## 第 2 页 · 将按产线区分的 KIT 整合为按通道单位的 1 个区域

position 保持不变，只将所属区域与 mapping 的挂靠目标改为 KIT-F / KIT-R。

**现状：按产线的 KIT 区域**
- KIT1401D-F：P01、P02
- KIT1401E-F：P03、P04
- KIT1401F-F：P05、P06
- mdm_rcs_area_line_mapping：1401D → KIT1401D-F / 1401E → KIT1401E-F / 1401F → KIT1401F-F

**变更后：通道共用的 KIT-F**（area_type=KIT／lane=front）
- P01、P02、P03、P04、P05、P06
- 空着的 position 可以放任何产线的台车
- mdm_rcs_area_line_mapping：1401D → KIT-F / 1401E → KIT-F / 1401F → KIT-F

产线名、position ID 为示意。rear 侧也同样整合到 KIT-R。

> 备注：将属于现有按产线 KIT（KIT1401D-F 等）的 position 改挂到按通道的大区域 KIT-F / KIT-R。mapping 的 KIT 行也更新为 KIT-F / KIT-R，并将按产线 KIT 的区域主数据无效化。图中的 position ID、产线名为示意。

---

## 第 3 页 · 主数据变更共 6 步

外山方案的手顺。共用化通过主数据挂靠变更实现，程序改修仅为空车判定的重新审视。

| 步骤 | 对象表 | 变更内容 |
|---|---|---|
| ① 创建共用区域 | mdm_rcs_area / mdm_rcs_area_relation | 新增 KIT-F / KIT-R（area_type=KIT、lane=front/rear） |
| ② position 改挂 | mdm_rcs_position | 将按产线 KIT 的 area_id 改为 KIT-F / KIT-R |
| ③ priority 更新 | mdm_rcs_position | 更新改挂后的 priority |
| ④ mapping 更新 | mdm_rcs_area_line_mapping | 将 KITxxxx-F/R 的 area_id 改为 KIT-F / KIT-R |
| ⑤ 旧区域无效化 | mdm_rcs_area | 按产线 KIT 设为 is_active=false |
| ⑥ 停车顺序重新设定 | mdm_rcs_position | priority 按整个通道重新分配 |

**切换时的注意点——进行中的数据**
未完成任务的 to_area_id 仍是旧 KIT。需要在 KIT 为空且没有任务的时间段切换。→ 要求不存在「向即将废止的 area 的搬运命令仍有效」的状态。是调整时机还是临时停止 BAT，需进一步讨论。

出处：RCS_Sequence&webAPI.xlsx（next_target・step_create_run・task_create）

> 备注：①～⑤ 是外山方案。下段 3 点是从设计书中可读出的额外必要项。
> - rcs_position_state：next_target ④ 在 rcs_position_state.area_id 中搜索空 position。
> - mdm_rcs_area_relation：next_target ②、task_create ⑤、step_create_run 的 AMR 调度参照区域间成本。mdm_rcs_area.area_group_id 也用于 AMR 调度条件。

---

## 第 4 页 · next_target 选择 KIT-F——只有空车判定需要重新审视

当前位置＝LOADING 的 DELIVERY 所经过的处理与变更后的处理：

| 处理 | 变更后 |
|---|---|
| ⑤ 取得 destination_area（投入产线） | 无变更 |
| ⑥ 从 mapping 取得 KIT/BUFFER/LINE → 返回 KIT-F | 由主数据对应 |
| 判定 KIT 是否空车 or 存在同一生产指示台车的空车 | **需要重新审视** |
| ④ 将 KIT-F 的空 position 按 priority 顺序取 1 条 | priority 重新设定 |

**再审视：存在同一生产指示台车的空车**
现在的条件是区域单位「无台车，或只有同一生产指示的台车」。
KIT-F 中只要有 1 台其他产线的台车就不合格，会被转到 BUFFER/LINE。
→ 只改主数据的话，共用效果出不来。需要将判定条件按产线单位重新审视（下一页）。

**结论**：除主数据变更、priority 重新设定外，还需要重新审视空车判定条件（程序改修）。

出处：RCS_Sequence&webAPI.xlsx（next_target ④〜⑥、流程图「KIT 空车 or 存在同一生产指示台车的空车」）

> 备注：next_target ⑥ 按 target_line_id＝投入产线、area_type IN (KIT,BUFFER,LINE)、target_lane_id＝任务的通道来搜索 mapping。将 mapping 的 KIT 行改为 KIT-F 后，无论哪条产线都会返回 KIT-F。
> 空车判定的 SQL 在设计书中没有（10/22 外山评论中委托查询后一直没有结果）。此处按现行实现以区域单位看「空 或 仅同一生产指示」的前提整理。需要向开发团队确认实现。
> ④ 是从 rcs_position_state 的空 position 按 mdm_rcs_position.priority 升序取 1 条。

---

## 第 5 页 · 空车判定是否要改为「按产线单位的同一生产指示」？

共用区域中，推荐能按产线保留传统意图的案 B。

| 方案 | KIT-F 可放置条件 | 优点 | 顾虑 |
|---|---|---|---|
| A　仅空位 | 空 position 有 1 个以上 | 改修最小。共用效果最大 | 同一产线的下一个生产指示会先进入 KIT，供给顺序可能混乱 → 如果在 BUFFER 放置时遵守手工搬运指示这个前提，也许没问题 |
| B　按产线单位（推荐） | 有空位 且 无同产线台车／仅同一生产指示 | 在保持传统意图的同时实现共用 | ・判定 SQL 改修。需要台车→投入产线的关联 ・停车场和二次配套工时可能会闲下来？ |
| C　按产线上限 | 有空位 且 同产线台车不足 N 台 | 也能防止占用偏差 | 上限值怎么定，新建主数据？产线主数据？ |

**案 B 的判定（示意）**
1. KIT-F 有空 position 存在
2. KIT-F 中的台车，同投入产线的台车为 0 台，或全部为同一生产指示
→ 两者都满足则 KIT-F，不满足则 BUFFER / LINE

**需与开发团队・现场确认的事项**
- 「同生产指示」条件的本来目的（保证供给顺序，还是台车的集中放置）——如果是集中放置，就必须考虑配置顺序……

> 备注：现行空车判定以产线专用 KIT 为前提，看「区域为空，或只有同一生产指示的台车」。共用区域中其他产线的台车会混在，因此判定范围缩小为「同投入产线的台车」（案 B）。案 A 改修最小，但同产线内生产指示会混杂。案 C 可作为偏差对策后续追加。

---

## 第 6 页 · 切换前要确定的事项

除空车判定改修外，还有残留在运用・数据・文档中的论点。

| 论点 | 内容 | 对应方案 |
|---|---|---|
| 空车判定（同生产指示） | 若仍按区域单位，会因其他产线的台车（变得不合格） | 改为案 A、B、C 中的某一种判定 |
| KIT 占用偏差 | 1 条产线用完 KIT-F 会导致其他产线材料供给停止 | 暂时监控。必要时追加案 C 的上限 |
| 停车顺序 | priority 为通道共用。不能做成偏向某条产线的顺序 | 现场确认能否以共通顺序运用 |
| 画面・报表 | 区域名变为 KIT-F / KIT-R | 确认 PDA・显示器的显示 |

> 备注：transport_request ③ 以「同投入产线的 job」来统计 mapping 区域的未完成任务，因此即使 KIT-F 化，也不会把其他产线的任务计入。

---

## 第 7 页 · 切换用 1 个事务执行

（原文标题在此处截断）在 KIT 为空、没有未完成任务的时间段执行，并准备回滚步骤。

1. **事前**：输出并保存对象区域・position・mapping
2. **条件**：空车判定的改修已发布。KIT 为空且没有未完成任务
3. **更新**：用右侧 SQL 在 1 个事务中执行
4. **确认**：2 条产线的台车能否混放在 KIT-F
5. **回滚**：用保存的数据恢复 area_id，并启用旧 KIT

```sql
BEGIN;
-- ① 添加共用区域
INSERT INTO mdm_rcs_area (area_id, area_type,
  target_lane_id, area_group_id, is_active)
VALUES ('KIT-F','KIT','front',:grp,true),
       ('KIT-R','KIT','rear', :grp,true);
Insert into mdm_rcs_area_relation

-- ②③ 改挂（front。Rear 同样）
UPDATE mdm_rcs_position   SET area_id='KIT-F'
 WHERE area_id IN (:旧KIT_F);
UPDATE mdm_rcs_area_line_mapping SET area_id='KIT-F'
 WHERE area_id IN (:旧KIT_F);
-- ④ 旧区域无效化
UPDATE mdm_rcs_area SET is_active=false
 WHERE area_id IN (:旧KIT_F);
COMMIT;
```

SQL 为示意。列名、lane 的值、area_group_id 按实际表调整。relation 的登记另行处理。

> 备注：切换前需确认在 rcs_transport_task / step 中没有 to_area_id 为旧 KIT 的未完成任务。⑤ priority 的重新分配，以及 mdm_rcs_area_relation 的 KIT-F / KIT-R 行登记，也在同一切换中进行。回滚是恢复已保存的 position・position_state・mapping 的 area_id，并将旧 KIT 设为 is_active=true。
