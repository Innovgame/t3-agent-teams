# 工单列表筛选

保留现有 openTickets 接口，增加可独立调用的 ticketsForOwner(tickets, ownerId)。

- 输入为工单对象数组。status 等于字符串 open 时工单开放。
- ownerId 是非负安全整数，0 是有效值。未分配的工单使用 null。
- 返回指定负责人名下所有开放的工单，按输入顺序保留原对象引用。没有命中时返回空数组。
- 不改变输入，不增加依赖。
