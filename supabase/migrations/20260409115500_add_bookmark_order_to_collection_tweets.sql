alter table public.collection_tweets
  add column if not exists bookmark_order bigint;

with ranked_collection_tweets as (
  select
    collection_id,
    tweet_id,
    (
      (extract(epoch from added_at) * 1000000)::bigint -
      row_number() over (
        partition by collection_id, added_at
        order by tweet_id desc
      )::bigint
    ) as computed_bookmark_order
  from public.collection_tweets
)
update public.collection_tweets as collection_tweets
set bookmark_order = ranked_collection_tweets.computed_bookmark_order
from ranked_collection_tweets
where collection_tweets.collection_id = ranked_collection_tweets.collection_id
  and collection_tweets.tweet_id = ranked_collection_tweets.tweet_id
  and collection_tweets.bookmark_order is null;

alter table public.collection_tweets
  alter column bookmark_order set not null;

alter table public.collection_tweets
  alter column bookmark_order set default (
    (extract(epoch from timezone('utc', now())) * 1000000)::bigint
  );

create index if not exists collection_tweets_collection_bookmark_order_idx
  on public.collection_tweets (collection_id, bookmark_order desc);
