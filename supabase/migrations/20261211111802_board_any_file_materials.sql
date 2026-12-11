-- Word documents and other files are uploaded as opaque bytes (.bin).
update storage.buckets
 set allowed_mime_types = array['image/png','image/jpeg','image/webp','image/gif','application/pdf','application/octet-stream']
 where id = 'board-materials';
