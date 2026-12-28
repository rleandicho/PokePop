-- Run the price refresh every day at 02:00 UTC instead of Sundays only.
-- The job and function keep their "weekly-price-refresh" name.
select cron.alter_job(jobid, schedule := '0 2 * * *') from cron.job where jobname = 'weekly-price-refresh';
