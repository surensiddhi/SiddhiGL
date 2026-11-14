-- help_menu.sql — adds "Help → User Manual" to the left menu, for every tenant and every role.
-- Screen: src/views/help.ts (route 'help', form_name vHelp), manual: public/help/operator-manual.html
-- Safe to run more than once. Run in the Supabase SQL editor AFTER the new Pages build is deployed,
-- otherwise users see a Help group whose link says "View not found".

insert into menus (code, parent_code, menu_item, node_type, form_name, sort_order, hidden, min_role, icon, hint_msg)
values ('99', null, 'Help', 'B', null, 90, false, null, 'help', null)
on conflict (code) do update
  set menu_item = excluded.menu_item, node_type = excluded.node_type, sort_order = excluded.sort_order,
      hidden = false, min_role = null, icon = excluded.icon;

insert into menus (code, parent_code, menu_item, node_type, form_name, sort_order, hidden, min_role, icon, hint_msg)
values ('991', '99', 'User Manual', 'F', 'vHelp', 10, false, null, null, 'How to do everyday tasks, step by step')
on conflict (code) do update
  set parent_code = excluded.parent_code, menu_item = excluded.menu_item, node_type = excluded.node_type,
      form_name = excluded.form_name, sort_order = excluded.sort_order, hidden = false, min_role = null,
      hint_msg = excluded.hint_msg;

-- Check: both rows, visible to all roles
select code, parent_code, menu_item, form_name, sort_order, min_role, hidden
from menus where code in ('99','991') order by code;

-- To hide it again without deleting:  update menus set hidden = true where code = '99';
