-- Job queues (messages carry only {job_id}) and Realtime authorization (WP-0.4).

select pgmq.create(queue_name)
from unnest(array['polish', 'archive', 'transcribe', 'maintenance']) as queue_name;

-- Receive-only on the private topic 'user:<uid>'. Only realtime.send (WP-0.5e) writes messages.
create policy saver_user_topic_receive on realtime.messages
  for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and (select realtime.topic()) = 'user:' || (select auth.uid())::text
  );
