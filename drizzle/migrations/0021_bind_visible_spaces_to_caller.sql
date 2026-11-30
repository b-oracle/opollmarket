CREATE OR REPLACE FUNCTION public.get_visible_spaces(_user_id uuid)
 RETURNS SETOF spaces
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH cfg AS (
    SELECT COALESCE(
      (SELECT enabled FROM public.feature_toggles WHERE feature_key = 'public_spaces_open'),
      false
    ) AS open_mode
  ),
  caller AS (
    SELECT CASE
      WHEN COALESCE(auth.role(), '') = 'service_role' THEN _user_id
      ELSE auth.uid()
    END AS uid
  )
  SELECT s.* FROM spaces s, cfg, caller c
  WHERE (_user_id IS NULL OR _user_id = c.uid OR COALESCE(auth.role(), '') = 'service_role')
  AND (
    (s.status IN ('live', 'scheduled')
      AND (
        s.host_id = c.uid
        OR EXISTS (
          SELECT 1 FROM space_invites si WHERE si.space_id = s.id AND si.invitee_id = c.uid
        )
        OR (
          s.is_private = false
          AND (
            cfg.open_mode = true
            OR EXISTS (
              SELECT 1 FROM follows f
              WHERE (f.follower_id = c.uid AND f.following_id = s.host_id)
                 OR (f.follower_id = s.host_id AND f.following_id = c.uid)
            )
          )
        )
      )
    )
    OR
    (s.status = 'ended' AND s.is_recorded = true AND s.recording_url IS NOT NULL
      AND s.ended_at >= now() - interval '7 days'
      AND (
        s.host_id = c.uid
        OR (
          s.is_private = false
          AND (
            cfg.open_mode = true
            OR EXISTS (
              SELECT 1 FROM follows f
              WHERE (f.follower_id = c.uid AND f.following_id = s.host_id)
                 OR (f.follower_id = s.host_id AND f.following_id = c.uid)
            )
          )
        )
      )
    )
  )
  ORDER BY
    CASE WHEN s.status = 'live' THEN 0 WHEN s.status = 'scheduled' THEN 1 ELSE 2 END,
    CASE WHEN s.status = 'live' THEN s.listener_count END DESC NULLS LAST,
    CASE WHEN s.status = 'live' THEN s.started_at END DESC NULLS LAST,
    s.scheduled_at ASC NULLS LAST,
    s.ended_at DESC NULLS LAST
  LIMIT 30;
$function$;