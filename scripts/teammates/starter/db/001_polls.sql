create table polls (
  id integer primary key,
  question text not null,
  closes_at text
);

create table options (
  id integer primary key,
  poll_id integer not null references polls (id),
  label text not null
);

insert into polls (id, question) values (1, 'What should we build next?');
insert into options (poll_id, label) values (1, 'Mobile view'), (1, 'Weekly digest'), (1, 'Slack alerts');
